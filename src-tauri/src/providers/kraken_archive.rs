//! Bounded selective reader for Kraken's published concatenated ZIP archives.
use crate::market::Candle;
use reqwest::{Client, StatusCode};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::io::Read;

pub const DISCOVERY_URL: &str = "https://support.kraken.com/articles/360047124832-downloadable-historical-ohlcvt-open-high-low-close-volume-trades-data";
const MAX_METADATA: usize = 8 * 1024 * 1024;
const MAX_MEMBER: usize = 4 * 1024 * 1024;
const MAX_EXPANDED: u64 = 16 * 1024 * 1024;
const MAX_REQUESTS: usize = 128;
type Result<T> = std::result::Result<T, String>;

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Object {
    url: String,
    size: u64,
    validator: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
struct Member {
    name: String,
    offset: u64,
    compressed: u64,
    expanded: u64,
    crc: u32,
    method: u16,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ArchiveIndex {
    objects: Vec<Object>,
    members: Vec<Member>,
}
impl ArchiveIndex {
    pub fn identity(&self) -> String {
        serde_json::to_string(&self.objects).unwrap_or_default()
    }
}

pub struct ArchiveReader {
    client: Client,
    requests: usize,
}
impl Default for ArchiveReader {
    fn default() -> Self {
        Self {
            client: Client::builder()
                .user_agent("ai-tradingeye historical archive reader")
                .timeout(std::time::Duration::from_secs(20))
                .build()
                .expect("HTTP client"),
            requests: 0,
        }
    }
}
impl ArchiveReader {
    fn request(&mut self) -> Result<()> {
        self.requests += 1;
        if self.requests > MAX_REQUESTS {
            return Err("Archive request limit".into());
        }
        Ok(())
    }
    async fn body(mut response: reqwest::Response, limit: usize) -> Result<Vec<u8>> {
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
            if bytes.len() + chunk.len() > limit {
                return Err("Archive byte limit".into());
            }
            bytes.extend_from_slice(&chunk);
        }
        Ok(bytes)
    }
    pub async fn discover(&mut self, url: &str) -> Result<Vec<Vec<String>>> {
        self.request()?;
        let response = self
            .client
            .get(url)
            .send()
            .await
            .map_err(|e| e.to_string())?
            .error_for_status()
            .map_err(|e| e.to_string())?;
        let body = String::from_utf8(Self::body(response, MAX_METADATA).await?)
            .map_err(|e| e.to_string())?;
        let mut groups: BTreeMap<String, BTreeMap<usize, String>> = BTreeMap::new();
        for fragment in body.split("https://assets.kraken.com/").skip(1) {
            let end = fragment
                .find(['"', '\'', '<', '>', ' ', '\\'])
                .unwrap_or(fragment.len());
            let path = &fragment[..end];
            if !path.contains("Kraken_OHLCVT_") {
                continue;
            }
            let (base, part) = if let Some((base, suffix)) = path.rsplit_once(".zip.part") {
                let Ok(part) = suffix.parse::<usize>() else {
                    continue;
                };
                (format!("{base}.zip"), part)
            } else if path.ends_with(".zip") {
                (path.to_string(), 0)
            } else {
                continue;
            };
            groups
                .entry(base)
                .or_default()
                .insert(part, format!("https://assets.kraken.com/{path}"));
        }
        if groups.is_empty() || groups.len() > 32 {
            return Err("Unsupported archive publication".into());
        }
        let mut releases = Vec::new();
        // Full release first; quarters are checked against manifest coverage by the service.
        let mut groups: Vec<_> = groups.into_iter().collect();
        groups.sort_by_key(|(name, _)| (!name.contains("Full"), name.clone()));
        for (_, parts) in groups {
            if parts.len() > 16 || parts.keys().copied().ne(0..parts.len()) {
                return Err("Non-contiguous archive parts".into());
            }
            releases.push(parts.into_values().collect());
        }
        Ok(releases)
    }
    async fn object(&mut self, url: String) -> Result<Object> {
        self.request()?;
        let response = self
            .client
            .head(&url)
            .send()
            .await
            .map_err(|e| e.to_string())?
            .error_for_status()
            .map_err(|e| e.to_string())?;
        let size = response
            .headers()
            .get("content-length")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.parse().ok())
            .filter(|v| *v > 0)
            .ok_or("Missing archive size")?;
        let validator = response
            .headers()
            .get("etag")
            .filter(|v| !v.as_bytes().starts_with(b"W/"))
            .or_else(|| response.headers().get("last-modified"))
            .and_then(|v| v.to_str().ok())
            .ok_or("Missing archive validator")?
            .to_string();
        Ok(Object {
            url,
            size,
            validator,
        })
    }
    async fn range(&mut self, objects: &[Object], start: u64, length: usize) -> Result<Vec<u8>> {
        if length > MAX_METADATA {
            return Err("Archive range limit".into());
        }
        let end = start
            .checked_add(length as u64)
            .ok_or("Archive offset overflow")?;
        let mut base = 0u64;
        let mut bytes = Vec::with_capacity(length);
        for object in objects {
            let object_end = base
                .checked_add(object.size)
                .ok_or("Archive size overflow")?;
            if start < object_end && end > base {
                let first = start.saturating_sub(base);
                let last = (end - base).min(object.size) - 1;
                self.request()?;
                let response = self
                    .client
                    .get(&object.url)
                    .header("Range", format!("bytes={first}-{last}"))
                    .header("If-Range", &object.validator)
                    .header("Accept-Encoding", "identity")
                    .send()
                    .await
                    .map_err(|e| e.to_string())?;
                if response.status() != StatusCode::PARTIAL_CONTENT {
                    return Err("Archive requires exact HTTP 206".into());
                }
                let expected = format!("bytes {first}-{last}/{}", object.size);
                if response
                    .headers()
                    .get("content-range")
                    .and_then(|v| v.to_str().ok())
                    != Some(expected.as_str())
                {
                    return Err("Invalid archive Content-Range".into());
                }
                let validator = response
                    .headers()
                    .get("etag")
                    .filter(|v| !v.as_bytes().starts_with(b"W/"))
                    .or_else(|| response.headers().get("last-modified"))
                    .and_then(|v| v.to_str().ok());
                if validator != Some(object.validator.as_str()) {
                    return Err("Archive changed during read".into());
                }
                let count = (last - first + 1) as usize;
                let chunk = Self::body(response, count).await?;
                if chunk.len() != count {
                    return Err("Truncated archive range".into());
                }
                bytes.extend(chunk);
            }
            base = object_end;
        }
        if bytes.len() != length {
            return Err("Archive range outside objects".into());
        }
        Ok(bytes)
    }
    pub async fn index(
        &mut self,
        urls: Vec<String>,
        cached: Option<ArchiveIndex>,
    ) -> Result<ArchiveIndex> {
        let mut objects = Vec::new();
        for url in urls {
            objects.push(self.object(url).await?);
        }
        if let Some(cached) = cached
            && serde_json::to_string(&cached.objects).ok() == serde_json::to_string(&objects).ok()
        {
            return Ok(cached);
        }
        let size = objects
            .iter()
            .try_fold(0u64, |sum, o| sum.checked_add(o.size))
            .ok_or("Archive size overflow")?;
        let tail_len = size.min(65557) as usize;
        let tail = self
            .range(&objects, size - tail_len as u64, tail_len)
            .await?;
        let eocd = tail
            .windows(4)
            .rposition(|w| w == b"PK\x05\x06")
            .ok_or("Missing ZIP directory")?;
        let mut directory_size = number(&tail, eocd + 12, 4)?;
        let mut directory_offset = number(&tail, eocd + 16, 4)?;
        if directory_size == u32::MAX as u64 || directory_offset == u32::MAX as u64 {
            if eocd < 20 || tail.get(eocd - 20..eocd - 16) != Some(b"PK\x06\x07") {
                return Err("Missing ZIP64 locator".into());
            }
            let offset = number(&tail, eocd - 12, 8)?;
            let record = self.range(&objects, offset, 56).await?;
            if record.get(..4) != Some(b"PK\x06\x06") {
                return Err("Invalid ZIP64 directory".into());
            }
            directory_size = number(&record, 40, 8)?;
            directory_offset = number(&record, 48, 8)?;
        }
        if directory_size > MAX_METADATA as u64 {
            return Err("ZIP directory limit".into());
        }
        let directory = self
            .range(&objects, directory_offset, directory_size as usize)
            .await?;
        let mut members = Vec::new();
        let mut pos = 0;
        while pos < directory.len() {
            if members.len() >= 50000 || directory.get(pos..pos + 4) != Some(b"PK\x01\x02") {
                return Err("Invalid ZIP directory entry".into());
            }
            if number(&directory, pos + 8, 2)? & 1 != 0 {
                return Err("Encrypted ZIP".into());
            }
            let name_len = number(&directory, pos + 28, 2)? as usize;
            let extra_len = number(&directory, pos + 30, 2)? as usize;
            let comment_len = number(&directory, pos + 32, 2)? as usize;
            let name = String::from_utf8(
                directory
                    .get(pos + 46..pos + 46 + name_len)
                    .ok_or("Truncated ZIP name")?
                    .to_vec(),
            )
            .map_err(|e| e.to_string())?;
            let mut expanded = number(&directory, pos + 24, 4)?;
            let mut compressed = number(&directory, pos + 20, 4)?;
            let mut offset = number(&directory, pos + 42, 4)?;
            let extra = directory
                .get(pos + 46 + name_len..pos + 46 + name_len + extra_len)
                .ok_or("Truncated ZIP extra")?;
            let mut ep = 0;
            while ep + 4 <= extra.len() {
                let tag = number(extra, ep, 2)?;
                let len = number(extra, ep + 2, 2)? as usize;
                let mut field = ep + 4;
                if tag == 1 {
                    for value in [&mut expanded, &mut compressed, &mut offset] {
                        if *value == u32::MAX as u64 {
                            *value = number(extra, field, 8)?;
                            field += 8;
                        }
                    }
                }
                ep = ep.checked_add(4 + len).ok_or("ZIP extra overflow")?;
            }
            members.push(Member {
                name,
                offset,
                compressed,
                expanded,
                crc: number(&directory, pos + 16, 4)? as u32,
                method: number(&directory, pos + 10, 2)? as u16,
            });
            pos += 46 + name_len + extra_len + comment_len;
        }
        Ok(ArchiveIndex { objects, members })
    }
    pub async fn member(&mut self, index: &ArchiveIndex, names: &[String]) -> Result<Vec<u8>> {
        let matches: Vec<_> = index
            .members
            .iter()
            .filter(|m| names.contains(&m.name))
            .collect();
        if matches.len() != 1 {
            return Err("Missing or ambiguous archive member".into());
        }
        let member = matches[0];
        if member.compressed > MAX_MEMBER as u64 || member.expanded > MAX_EXPANDED {
            return Err("Archive member limit".into());
        }
        let header = self.range(&index.objects, member.offset, 30).await?;
        if header.get(..4) != Some(b"PK\x03\x04") {
            return Err("Invalid ZIP local header".into());
        }
        let skip = 30 + number(&header, 26, 2)? + number(&header, 28, 2)?;
        let bytes = self
            .range(
                &index.objects,
                member
                    .offset
                    .checked_add(skip)
                    .ok_or("ZIP offset overflow")?,
                member.compressed as usize,
            )
            .await?;
        let expanded = match member.method {
            0 => bytes,
            8 => {
                let mut out = Vec::new();
                flate2::read::DeflateDecoder::new(bytes.as_slice())
                    .take(MAX_EXPANDED + 1)
                    .read_to_end(&mut out)
                    .map_err(|e| e.to_string())?;
                out
            }
            _ => return Err("Unsupported ZIP compression".into()),
        };
        if expanded.len() as u64 != member.expanded || crc32fast::hash(&expanded) != member.crc {
            return Err("Archive CRC or size mismatch".into());
        }
        Ok(expanded)
    }
}
fn number(bytes: &[u8], offset: usize, count: usize) -> Result<u64> {
    let slice = bytes
        .get(offset..offset.checked_add(count).ok_or("ZIP offset overflow")?)
        .ok_or("Truncated ZIP field")?;
    Ok(slice
        .iter()
        .enumerate()
        .fold(0u64, |value, (i, b)| value | ((*b as u64) << (i * 8))))
}

pub fn parse_daily(bytes: &[u8], now: i64) -> Result<Vec<Candle>> {
    let text = std::str::from_utf8(bytes).map_err(|e| e.to_string())?;
    let mut candles = BTreeMap::new();
    for (index, line) in text.lines().enumerate() {
        if index >= 30000 || line.len() > 1024 {
            return Err("Archive CSV work limit".into());
        }
        let fields: Vec<_> = line.split(',').collect();
        if fields.len() != 7 {
            return Err("Invalid archive CSV columns".into());
        }
        let open_time: i64 = fields[0].parse().map_err(|_| "Invalid archive timestamp")?;
        let values = fields[1..6]
            .iter()
            .map(|s| s.parse::<f64>().map_err(|_| "Invalid archive number"))
            .collect::<std::result::Result<Vec<_>, _>>()?;
        let _: u64 = fields[6]
            .parse()
            .map_err(|_| "Invalid archive trade count")?;
        if open_time < 0
            || open_time % 86400 != 0
            || open_time > now - 86400
            || values.iter().any(|v| !v.is_finite())
            || values[..4].iter().any(|v| *v <= 0.)
            || values[4] < 0.
            || values[1] < values[0].max(values[3])
            || values[2] > values[0].min(values[3])
            || values[1] < values[2]
        {
            return Err("Invalid archive Candle".into());
        }
        let candle = Candle {
            open_time,
            open: values[0],
            high: values[1],
            low: values[2],
            close: values[3],
            volume: values[4],
            is_closed: true,
        };
        if candles.insert(open_time, candle).is_some() {
            return Err("Duplicate archive day".into());
        }
    }
    if candles.is_empty() {
        return Err("Empty archive member".into());
    }
    Ok(candles.into_values().collect())
}
