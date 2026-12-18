use std::collections::HashMap;
use std::fmt;
use std::future::Future;
use std::pin::Pin;

use reqwest::Client;
use serde::Deserialize;
use serde_json::Value;

use crate::ipc::{IpcError, IpcErrorCode};
use crate::market::{AssetClass, Candle, DataProvider, Instrument, Timeframe};

pub const DEFAULT_KRAKEN_API_BASE_URL: &str = "https://api.kraken.com";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KrakenApiError {
    pub message: String,
    pub status: Option<u16>,
    pub kraken_errors: Vec<String>,
}

impl KrakenApiError {
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            status: None,
            kraken_errors: Vec::new(),
        }
    }

    pub fn http_status(endpoint: &str, status: u16) -> Self {
        Self {
            message: format!("Kraken {endpoint} request failed with HTTP {status}"),
            status: Some(status),
            kraken_errors: Vec::new(),
        }
    }

    pub fn api_errors(endpoint: &str, errors: Vec<String>) -> Self {
        let joined = errors.join(", ");
        Self {
            message: format!("Kraken {endpoint} API error: {joined}"),
            status: None,
            kraken_errors: errors,
        }
    }
}

impl fmt::Display for KrakenApiError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for KrakenApiError {}

impl From<KrakenApiError> for IpcError {
    fn from(value: KrakenApiError) -> Self {
        IpcError::new(IpcErrorCode::ProviderFailure, value.message)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct FetchKrakenOhlcResult {
    pub candles: Vec<Candle>,
    pub last: i64,
}

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

pub trait KrakenMarketClient: Send + Sync {
    fn fetch_archive_member_names<'a>(
        &'a self,
        instrument: &'a str,
    ) -> BoxFuture<'a, Result<Vec<String>, KrakenApiError>> {
        Box::pin(async move {
            let pairs = self.fetch_asset_pairs().await?;
            let pair = pairs
                .iter()
                .find(|pair| pair.id == instrument)
                .ok_or_else(|| KrakenApiError::new("Unknown archive Pair"))?;
            Ok(super::kraken_archive::daily_member_names(&pair.symbol))
        })
    }
    fn fetch_asset_pairs(&self) -> BoxFuture<'_, Result<Vec<Instrument>, KrakenApiError>>;

    fn fetch_ohlc(
        &self,
        pair: String,
        timeframe: Timeframe,
        since: Option<i64>,
    ) -> BoxFuture<'_, Result<FetchKrakenOhlcResult, KrakenApiError>>;
}

#[derive(Debug, Clone)]
pub struct KrakenRestClient {
    client: Client,
    base_url: String,
}

impl KrakenRestClient {
    pub fn new(base_url: Option<String>) -> Self {
        let resolved = base_url
            .map(|url| url.trim().trim_end_matches('/').to_string())
            .filter(|url| !url.is_empty())
            .unwrap_or_else(|| DEFAULT_KRAKEN_API_BASE_URL.to_string());

        Self {
            client: Client::new(),
            base_url: resolved,
        }
    }

    pub fn base_url(&self) -> &str {
        &self.base_url
    }

    async fn fetch_json(
        &self,
        url: &str,
        query: &[(&str, String)],
        endpoint_label: &str,
    ) -> Result<Value, KrakenApiError> {
        let mut request = self.client.get(url).header("accept", "application/json");
        if !query.is_empty() {
            request = request.query(query);
        }

        let response = request.send().await.map_err(|err| {
            KrakenApiError::new(format!(
                "Kraken {endpoint_label} network request failed: {err}"
            ))
        })?;

        let status = response.status();
        if !status.is_success() {
            return Err(KrakenApiError::http_status(endpoint_label, status.as_u16()));
        }

        let envelope: KrakenEnvelope = response.json().await.map_err(|_| {
            KrakenApiError::new(format!("Kraken {endpoint_label} returned invalid JSON"))
        })?;

        if let Some(errors) = envelope.error
            && !errors.is_empty()
        {
            return Err(KrakenApiError::api_errors(endpoint_label, errors));
        }

        match envelope.result {
            Some(result) if result.is_object() => Ok(result),
            _ => Err(KrakenApiError::new(format!(
                "Kraken {endpoint_label} response missing result payload"
            ))),
        }
    }
}

impl KrakenMarketClient for KrakenRestClient {
    fn fetch_archive_member_names<'a>(
        &'a self,
        instrument: &'a str,
    ) -> BoxFuture<'a, Result<Vec<String>, KrakenApiError>> {
        Box::pin(async move {
            let result = self
                .fetch_json(
                    &format!("{}/0/public/AssetPairs", self.base_url),
                    &[],
                    "AssetPairs",
                )
                .await?;
            let object = result
                .as_object()
                .ok_or_else(|| KrakenApiError::new("Invalid archive Pair catalog"))?;
            let mut candidates = Vec::new();
            let mut matches = 0;
            for (key, value) in object {
                if value["status"]
                    .as_str()
                    .is_some_and(|status| status != "online")
                {
                    continue;
                }
                let Some(wsname) = value["wsname"].as_str() else {
                    continue;
                };
                let Some((base, quote)) = wsname.split_once('/') else {
                    continue;
                };
                let symbol = format!(
                    "{}/{}",
                    normalize_kraken_asset(base),
                    normalize_kraken_asset(quote)
                );
                if format!("KRAKEN:{symbol}") != instrument {
                    continue;
                }
                matches += 1;
                candidates.extend(super::kraken_archive::daily_member_names(&symbol));
                for name in [Some(key.as_str()), value["altname"].as_str(), Some(wsname)]
                    .into_iter()
                    .flatten()
                {
                    let compact = name.replace('/', "");
                    if compact.bytes().all(|b| b.is_ascii_alphanumeric()) {
                        candidates.push(format!("{compact}_1440.csv"));
                    }
                }
            }
            if matches != 1 {
                return Err(KrakenApiError::new("Unknown or ambiguous archive Pair"));
            }
            candidates.sort();
            candidates.dedup();
            Ok(candidates)
        })
    }

    fn fetch_asset_pairs(&self) -> BoxFuture<'_, Result<Vec<Instrument>, KrakenApiError>> {
        Box::pin(async move {
            let url = format!("{}/0/public/AssetPairs", self.base_url);
            let result = self.fetch_json(&url, &[], "AssetPairs").await?;
            let raw_map: HashMap<String, KrakenAssetPairRaw> = serde_json::from_value(result)
                .map_err(|_| {
                    KrakenApiError::new("Kraken AssetPairs response had an unexpected format")
                })?;

            let mut instruments = Vec::new();
            for info in raw_map.into_values() {
                if info.status.as_deref() != Some("online") {
                    continue;
                }
                let Some(wsname) = info.wsname.as_deref() else {
                    continue;
                };
                let Some((raw_base, raw_quote)) = wsname.split_once('/') else {
                    continue;
                };
                if raw_base.trim().is_empty() || raw_quote.trim().is_empty() {
                    continue;
                }

                let base = normalize_kraken_asset(raw_base);
                let quote = normalize_kraken_asset(raw_quote);
                let symbol = format!("{base}/{quote}");

                instruments.push(Instrument {
                    id: format!("KRAKEN:{symbol}"),
                    provider: DataProvider::Kraken,
                    asset_class: AssetClass::Crypto,
                    exchange: "KRAKEN".to_string(),
                    symbol: symbol.clone(),
                    display_name: symbol.clone(),
                    base: Some(base),
                    quote: Some(quote),
                    wire_symbol: symbol,
                    price_decimals: info.pair_decimals.unwrap_or(2),
                    volume_decimals: info.lot_decimals.unwrap_or(8),
                });
            }

            Ok(instruments)
        })
    }

    fn fetch_ohlc(
        &self,
        pair: String,
        timeframe: Timeframe,
        since: Option<i64>,
    ) -> BoxFuture<'_, Result<FetchKrakenOhlcResult, KrakenApiError>> {
        Box::pin(async move {
            let native_tf = timeframe.native_kraken();
            let url = format!("{}/0/public/OHLC", self.base_url);
            let mut query = vec![
                ("pair", pair),
                ("interval", native_tf.kraken_interval_minutes().to_string()),
            ];
            if let Some(since_ts) = since {
                query.push(("since", since_ts.to_string()));
            }

            let result = self.fetch_json(&url, &query, "OHLC").await?;
            let Some(obj) = result.as_object() else {
                return Err(KrakenApiError::new(
                    "Kraken OHLC response missing result payload",
                ));
            };

            let last = obj.get("last").and_then(parse_json_i64).unwrap_or(0);

            let raw_rows = obj
                .iter()
                .find(|(key, _)| key.as_str() != "last")
                .and_then(|(_, val)| val.as_array())
                .ok_or_else(|| KrakenApiError::new("Kraken OHLC response missing candle series"))?;

            let mut candles = Vec::with_capacity(raw_rows.len());
            for row_val in raw_rows {
                let row = row_val.as_array().ok_or_else(|| {
                    KrakenApiError::new("Kraken OHLC response contained malformed candle row")
                })?;
                if row.len() < 7 {
                    return Err(KrakenApiError::new(
                        "Kraken OHLC response contained incomplete candle tuple",
                    ));
                }

                let open_time = parse_json_i64(&row[0]).ok_or_else(|| {
                    KrakenApiError::new("Kraken OHLC response contained invalid openTime")
                })?;
                let open = parse_json_f64(&row[1])?;
                let high = parse_json_f64(&row[2])?;
                let low = parse_json_f64(&row[3])?;
                let close = parse_json_f64(&row[4])?;
                let volume = parse_json_f64(&row[6])?;

                let candle = Candle {
                    open_time,
                    open,
                    high,
                    low,
                    close,
                    volume,
                    is_closed: open_time <= last,
                };
                if !candle.has_finite_numbers() {
                    return Err(KrakenApiError::new(
                        "Kraken OHLC response contained non-finite numeric values",
                    ));
                }
                candles.push(candle);
            }

            Ok(FetchKrakenOhlcResult { candles, last })
        })
    }
}

#[derive(Debug, Deserialize)]
struct KrakenEnvelope {
    error: Option<Vec<String>>,
    result: Option<Value>,
}

#[derive(Debug, Deserialize)]
struct KrakenAssetPairRaw {
    wsname: Option<String>,
    pair_decimals: Option<i64>,
    lot_decimals: Option<i64>,
    status: Option<String>,
}

fn normalize_kraken_asset(asset: &str) -> String {
    let upper = asset.trim().to_ascii_uppercase();
    if upper == "XBT" {
        "BTC".to_string()
    } else {
        upper
    }
}

fn parse_json_i64(value: &Value) -> Option<i64> {
    if let Some(v) = value.as_i64() {
        return Some(v);
    }
    if let Some(v) = value.as_u64() {
        return i64::try_from(v).ok();
    }
    if let Some(s) = value.as_str() {
        return s.parse::<i64>().ok();
    }
    None
}

fn parse_json_f64(value: &Value) -> Result<f64, KrakenApiError> {
    let parsed = if let Some(n) = value.as_f64() {
        Some(n)
    } else if let Some(s) = value.as_str() {
        s.parse::<f64>().ok()
    } else {
        None
    };

    match parsed {
        Some(n) if n.is_finite() => Ok(n),
        _ => Err(KrakenApiError::new(
            "Kraken OHLC response contained non-finite numeric values",
        )),
    }
}

#[cfg(test)]
mod tests {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    use super::*;

    async fn spawn_one_shot_http_server(
        status: u16,
        body: &'static str,
    ) -> (String, tokio::task::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buf = [0u8; 4096];
            let n = socket.read(&mut buf).await.unwrap();
            let req = String::from_utf8_lossy(&buf[..n]).to_string();
            let first_line = req.lines().next().unwrap_or("").to_string();
            let resp = format!(
                "HTTP/1.1 {status} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            socket.write_all(resp.as_bytes()).await.unwrap();
            first_line
        });
        (format!("http://{addr}"), handle)
    }

    #[tokio::test]
    async fn fetches_and_normalizes_online_kraken_asset_pairs() {
        let body = r#"{
            "error": [],
            "result": {
                "XXBTZUSD": {
                    "wsname": "XBT/USD",
                    "pair_decimals": 1,
                    "lot_decimals": 8,
                    "status": "online"
                },
                "XETHZEUR": {
                    "wsname": "ETH/EUR",
                    "pair_decimals": 2,
                    "lot_decimals": 8,
                    "status": "online"
                },
                "OFFLINEPAIR": {
                    "wsname": "FOO/USD",
                    "pair_decimals": 2,
                    "lot_decimals": 8,
                    "status": "cancel_only"
                },
                "NOWSNAME": {
                    "status": "online"
                }
            }
        }"#;

        let (base_url, req_handle) = spawn_one_shot_http_server(200, body).await;
        let client = KrakenRestClient::new(Some(base_url));
        let mut pairs = client.fetch_asset_pairs().await.unwrap();
        pairs.sort_by(|a, b| a.id.cmp(&b.id));

        let req_line = req_handle.await.unwrap();
        assert!(req_line.starts_with("GET /0/public/AssetPairs "));
        assert_eq!(pairs.len(), 2);
        assert_eq!(pairs[0].id, "KRAKEN:BTC/USD");
        assert_eq!(pairs[0].symbol, "BTC/USD");
        assert_eq!(pairs[0].wire_symbol, "BTC/USD");
        assert_eq!(pairs[0].price_decimals, 1);
        assert_eq!(pairs[0].volume_decimals, 8);
        assert_eq!(pairs[1].id, "KRAKEN:ETH/EUR");
    }

    #[tokio::test]
    async fn fetches_ohlc_with_since_and_marks_closed_vs_forming_candles() {
        let body = r#"{
            "error": [],
            "result": {
                "XXBTZUSD": [
                    [1704067200, "42000.1", "43000.0", "41500.0", "42500.5", "42200.0", "123.45", 100],
                    [1704153600, "42500.5", "44000.0", "42400.0", "43800.0", "43100.0", "56.78", 50]
                ],
                "last": 1704067200
            }
        }"#;

        let (base_url, req_handle) = spawn_one_shot_http_server(200, body).await;
        let client = KrakenRestClient::new(Some(base_url));
        let res = client
            .fetch_ohlc("BTC/USD".to_string(), Timeframe::D1, Some(1_704_067_200))
            .await
            .unwrap();

        let req_line = req_handle.await.unwrap();
        assert!(req_line.contains("/0/public/OHLC?"));
        assert!(req_line.contains("pair=BTC%2FUSD"));
        assert!(req_line.contains("interval=1440"));
        assert!(req_line.contains("since=1704067200"));

        assert_eq!(res.last, 1_704_067_200);
        assert_eq!(res.candles.len(), 2);
        assert!(res.candles[0].is_closed);
        assert!(!res.candles[1].is_closed);
        assert_eq!(res.candles[0].open, 42000.1);
        assert_eq!(res.candles[0].volume, 123.45);
    }

    #[tokio::test]
    async fn maps_http_and_kraken_envelope_errors() {
        let (base_url, _) =
            spawn_one_shot_http_server(429, r#"{"error":["EAPI:Rate limit exceeded"]}"#).await;
        let client = KrakenRestClient::new(Some(base_url));
        let err = client
            .fetch_ohlc("BTC/USD".to_string(), Timeframe::H1, None)
            .await
            .unwrap_err();
        assert_eq!(err.status, Some(429));
        assert!(err.message.contains("HTTP 429"));
        assert_eq!(IpcError::from(err).code, IpcErrorCode::ProviderFailure);

        let (base_url2, _) =
            spawn_one_shot_http_server(200, r#"{"error":["EQuery:Unknown asset pair"]}"#).await;
        let client2 = KrakenRestClient::new(Some(base_url2));
        let err2 = client2
            .fetch_ohlc("NOPE/USD".to_string(), Timeframe::H1, None)
            .await
            .unwrap_err();
        assert_eq!(err2.kraken_errors, vec!["EQuery:Unknown asset pair"]);
        assert!(err2.message.contains("EQuery:Unknown asset pair"));
    }
}
