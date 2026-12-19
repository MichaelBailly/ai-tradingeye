# Kraken historical daily Candle sources

Observed **2026-12-18**. Primary-source research plus bounded live HTTP probes. No bulk archive download and no application behavior changes.

## Finding

No documented direct per-Pair OHLC archive download was found in the primary sources reviewed. Kraken publishes bulk archives containing per-Pair CSVs. A documented per-Pair alternative exists: paginate public **Trades**, then aggregate locally. Selective archive extraction through HTTP ranges **worked in live probes**, including a CSV spanning two parts. It is not a documented Kraken service contract; range failures must leave existing chart data usable.

## Published archives

The [French OHLCVT page](https://support.kraken.com/fr/articles/360047124832-downloadable-historical-ohlcvt-open-high-low-close-volume-trades-data) lists five approximately 2 GB parts, instructs concatenating them before extraction, and provides part checksums. It says full coverage ends June 30, 2026; the [English page](https://support.kraken.com/articles/360047124832-downloadable-historical-ohlcvt-open-high-low-close-volume-trades-data) instead says September 30, 2026. Both show a November 2 update date. Live extraction of the full archive manifest and two daily CSVs confirms September 30, 2026 coverage for the sampled files; coverage must be checked per Pair rather than assumed to extend through today.

The English page lists Q1/Q2/Q3 2026 incremental ZIPs and daily (`1440`) data. CSVs have no header: `timestamp,open,high,low,close,volume,trades`; price is in quote asset and volume in base asset. Non-trading intervals are omitted. Each archive reportedly includes `MANIFEST.json`. The inspected daily filenames are `XBTUSD_1440.csv` and `ETHUSD_1440.csv`; the manifest is described below. Other Pair aliases still need robust catalog mapping. These pages describe archive containers, not a Pair query/download endpoint. [Source](https://support.kraken.com/articles/360047124832-downloadable-historical-ohlcvt-open-high-low-close-volume-trades-data).

The [trade-history archive](https://support.kraken.com/articles/360047543791-downloadable-historical-market-data-time-and-sales-) is another bulk source, currently fourteen approximately 2 GB parts with per-Pair CSVs. This offers no documented advantage for silent daily backfill over OHLCVT.

## Range extraction: mechanism and limits

ZIP central-directory records describe member offsets and compressed lengths; ZIP64 supports large archives. In principle, fetch the archive tail, obtain directory metadata, locate the selected Pair's daily member, fetch its local header/compressed payload, then decompress and validate its CRC. For concatenated parts, global offsets must map to individual objects, including members crossing part boundaries. A `.partNN` object is not necessarily an independently extractable ZIP. This mechanism was verified against the current Kraken objects using a seekable Python HTTP reader and the standard-library `zipfile` parser. [PKWARE ZIP specification](https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT).

HTTP servers may ignore `Range`. A usable probe must verify **206**, exact `Content-Range`, requested body length, and stable representation validators; `Accept-Ranges` alone is insufficient. Abort unexpected full-body responses before buffering them. Resuming across object changes requires validation, such as `If-Range`. [RFC 9110, range requests](https://www.rfc-editor.org/rfc/rfc9110.html#name-range-requests).

Production code still needs object-validator consistency across requests, cancellation, bounded decompression and metadata validation. Directory readability, Deflate extraction, two daily member names, boundary-spanning extraction, and quarterly ZIP access passed the probes below. A selected member's CRC does not validate the entire archive's published SHA-256. A CDN permission error also does not establish that HTTP ranges are unsupported.

## REST alternative and coverage bridge

Kraken explicitly documents fetching the entire per-Pair trading history with `/0/public/Trades`: `since=0` starts at the first trade, timestamp cursors use nanoseconds, and subsequent requests pass the returned `last`. Local aggregation can produce arbitrary OHLC Timeframes. [Advanced API FAQ](https://support.kraken.com/articles/advanced-api-faq). Preserve cursors as strings; checkpoint the cursor and any partially aggregated day atomically. Kraken's [example client](https://support.kraken.com/articles/360029077772-python-code-to-retrieve-historical-time-and-sales-trading-history-) demonstrates cursor iteration, but its unbounded retries are unsuitable for this task.

Trades returns 1,000 trades by default. This is a trade-count workload rather than a day-count workload. [Endpoint documentation](https://docs.kraken.com/api-reference/market-data/get-recent-trades). Kraken advises at most one public request per second and says Trades/OHLC limits depend on IP and Pair. [Public rate limits](https://support.kraken.com/ca/articles/206548367-what-are-the-api-rate-limits-). Illustratively, 10 million trades at 1,000 per response require approximately 10,000 sequential requests, about 2.8 hours at that cadence before latency/retries; this is arithmetic, not a measured Pair size. Full-history Trades is feasible but may be poorly suited to quick invisible backfill.

The current [OHLC reference](https://docs.kraken.com/api-reference/market-data/get-ohlc-data) says **720 committed entries plus the current entry**, up to 721 total; older entries cannot be selected with `since`. The final entry is always forming. It documents empty intervals as previous-close OHLC with zero count/volume/VWAP, unlike archive omission. REST rows also contain VWAP, unlike archive CSVs. Do not reuse positional parsing blindly. The listed `21600` interval is 15 days, not a calendar month.

Design inference: bridge an archive cutoff to current data using daily REST only when actual date ranges overlap; inspect timestamps rather than assuming coverage from the article. Quarterly updates can extend older bases; never import overlapping updates additively. A stale base beyond REST reach requires another archive update or Trades reconstruction. Daily history can feed UTC calendar-month and week aggregation, with an explicit policy for missing no-trade days and incomplete boundary buckets.

## Implications for the requested silent behavior

Recommended application policy, not Kraken guarantees: start one bounded job only for the displayed Kraken Pair on `1D`/`1W`/`1M`; cancel requests, parsing, and scheduled retries when selection changes. Persist validated Candles plus source identity and coverage/checkpoints; never equate cancellation or failure with complete history. Bound bytes, decompressed bytes, requests, time, and retries; apply backoff/cooldown and leave cached history usable without buttons or configuration. Do not fall back automatically to multi-GB whole-archive transfer when ranges fail.

This proposal reopens the archive rejection in [ADR-0002](../adr/0002-kraken-only-data-and-monthly-rollup.md). Rust orchestration and SQLite ownership should follow [ADR-0012](../adr/0012-tauri-rust-backend-and-persistence.md). Sampled transport feasibility is established. General Pair mapping, release discovery, and the production safeguards below remain integration work.

## Live probe results

These are observations of the linked first-party assets on December 18, 2026, not availability guarantees. Requests used `Range` and a descriptive User-Agent; every response was required to have status 206, the exact requested `Content-Range`, and the exact body length. Reads were capped at 8 MiB per request and 20 MiB per probe. Initial probes in the earlier conversation received 403; subsequent probes succeeded. The cause was not established.

The full archive is a concatenated ZIP64 object: parts 00–03 each reported 2,097,152,000 bytes and part 04 reported 1,157,945,626 bytes, totaling 9,546,553,626 bytes. URLs and current part names come from [Kraken’s download page](https://support.kraken.com/articles/360047124832-downloadable-historical-ohlcvt-open-high-low-close-volume-trades-data). Reading its tail and central directory transferred 852,472 bytes and exposed 12,352 entries. This did not require transferring the earlier parts in full.

Fetching `ETHUSD_1440.csv`, `XBTUSD_1440.csv`, and `MANIFEST.json`, including the index, transferred **1,109,271 bytes in 13 range requests**. Both CSVs use Deflate and passed CRC validation. Their compressed sizes were 117,802 and 138,652 bytes respectively. ETH/USD contains 4,067 daily rows, starting August 7, 2015; BTC/USD contains 4,731 daily rows, starting October 6, 2013. Both end September 30, 2026. These first rows describe the sampled files, not a guarantee of inception completeness.

The manifest reports product `ohlcvt`, schema version 1, release `r1`, generation date October 1, 2026, coverage September 11, 2013–September 30, 2026, 1,760 Pairs, and headerless columns `timestamp, open, high, low, close, volume, trades`. Read the manifest and member timestamps rather than a localized article cutoff. The current manifest has no per-member cryptographic hashes; ZIP CRC checks are corruption checks, not whole-release SHA-256 verification.

A separate boundary probe successfully extracted and CRC-checked `LOFIUSD_1.csv`, whose 833,314-byte compressed payload crosses a part boundary. It transferred 1,685,829 bytes including the index. This validates cross-part address mapping; the one-minute member was used only as a transport test and does not expand the requested Timeframes.

For `Kraken_OHLCVT_2026Q3.zip`, the server reported 576,348,633 bytes. Its index contains 10,054 entries; fetching the same two daily files and manifest required **611,065 bytes in 12 requests**. Each daily file contains 92 rows, July 1–September 30, 2026, and passed CRC validation. The full archive already includes this quarter, so importing it again is unnecessary for this release.

A [live daily REST request](https://api.kraken.com/0/public/OHLC?pair=XBTUSD&interval=1440&since=0) returned 721 entries from December 28, 2024 through the forming December 18, 2026 Candle. There are **642 overlapping dates** with the sampled full BTC/USD archive. Decimal comparison found no differences in open/high/low/close; 641 volume values differed (many only by REST rounding, maximum absolute difference 0.0151474395717), and one trade count differed by 23. Prefer REST values on overlap; never add overlapping volumes. This sample establishes a coverage bridge for BTC/USD, not every Pair or future release.

## Recommended next implementation shape

- Fetch only the displayed Kraken Pair’s daily archive member when `1D`, `1W`, or `1M` is selected; reuse the cached index across Pairs. Discover current published archive links and inspect manifests rather than hardcoding the observed five part sizes or a guessed quarter URL.
- Fetch only needed releases; use daily REST for recent coverage when it overlaps the archive. If there is a gap beyond REST reach, retain available data and retry later rather than silently treating that gap as empty trading days.
- Keep daily data as the shared historical source for weekly/monthly aggregation. Reuse the existing monthly rollup; add weekly aggregation aligned to Kraken’s native weekly buckets and verify overlap before replacing any existing weekly history. Do not mark an archive-boundary week/month complete without all available constituent daily coverage.
- Fill only older history; preserve newer cached/REST values and the Forming Candle. Preserve the current Viewport as older Candles are prepended.
- Cancel network work, parsing and retries on selection change. Retain validated completed work; a cancelled file extraction may restart cheaply using the cached index rather than requiring byte-level resume. Use selection generations so late results cannot alter the newly displayed chart.
- Track source version and successful coverage separately from candle presence: no-trade omissions, missing members, cancellation, and network errors do not prove completion. Refresh release discovery on a bounded schedule so a completed historical import can discover later quarterly updates.
- Require exact range responses, stable per-part validators, bounded metadata/payload sizes and CRC validation. If the CDN rejects ranges or returns 200, stop the background attempt without buffering a full archive. Retry with bounded backoff and keep diagnostics out of the normal chart flow.

This supports the agreed automatic flow without configuration or buttons. It does not yet settle the policy for normalizing no-trade days, the retry/discovery cadence, or weekly boundary behavior. Those choices belong in the next design round; this investigation does not authorize an implementation by itself.
