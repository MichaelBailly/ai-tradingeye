# Separate OKX market data by region while sharing Drawings

The same OKX spot Pair keeps its [exchange-qualified Instrument identity](0009-multi-provider-instruments-and-alpaca-stocks.md) across OKX Regions, so switching regions preserves the selected Instrument and its Drawings. We keep each region’s catalog, Candles and history progress separate because availability can differ and we cannot assume identical price histories. This costs extra storage when users switch regions, but allows them to return without downloading the same history again.

A region change stops outstanding OKX work before refreshing the catalog and reconnecting the chart. If the selected Pair is unavailable, keep the selection and offer to change the Pair or region. Never silently use another region’s data.
