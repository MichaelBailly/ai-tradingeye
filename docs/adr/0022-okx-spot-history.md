# Retain OKX spot history across all Timeframes

OKX provides paginated spot Candles, so the chart can show recent prices immediately and retrieve older history in the background on all five Timeframes, including intraday. Only the displayed OKX Pair and Timeframe drive downloads. Switching either stops the work, and returning resumes it from retained history until OKX has no older Candles.

We accept growing local storage to keep previously downloaded history available offline and avoid fetching it again. A Pair leaving the active catalog does not erase its Candles or Drawings. Kraken’s [daily archive policy](0015-automatic-kraken-archive-history.md) remains unchanged.
