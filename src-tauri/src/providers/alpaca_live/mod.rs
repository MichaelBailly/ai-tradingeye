pub mod aggregator;
pub mod clock;
pub mod hub;
#[cfg(test)]
mod hub_tests;
pub mod subscriptions;
pub mod transport;
pub mod ws_protocol;

pub use aggregator::{
    AlpacaBarAggregator, AlpacaSubscriptionFeed, alpaca_feed_for_timeframe,
    get_alpaca_week_start_seconds,
};
pub use clock::{
    AlpacaClockSnapshot, AlpacaMarketClock, ClockFuture, DEFAULT_CLOCK_SAFETY_TTL_MS,
    HttpAlpacaMarketClock, parse_clock_response, parse_rfc3339_to_unix_millis,
    resolve_alpaca_market_status,
};
pub use hub::{
    AlpacaLiveHub, AlpacaLiveHubOptions, DEFAULT_ALPACA_MAX_SYMBOLS, DEFAULT_TEARDOWN_GRACE,
};
pub use subscriptions::{
    ACKNOWLEDGEMENT_TIMEOUT, AlpacaFeedRequest, AlpacaSubscriptionState, FeedAction,
    FeedMembershipStatus, SubscriptionEffects,
};
pub use transport::{AlpacaWsTransport, SocketEvent, SocketHandle, TungsteniteAlpacaTransport};
pub use ws_protocol::{
    ALPACA_WS_BASE_URL, AlpacaWsBar, AlpacaWsBarKind, AlpacaWsControlMessage,
    ParsedAlpacaWsMessages, SubscriptionSnapshot, get_alpaca_ws_url, parse_alpaca_ws_messages,
};
