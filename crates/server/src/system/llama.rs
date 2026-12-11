//! What llama-server says about itself, which includes the job engine's traffic that never
//! passes through Asterick's gate.

use std::time::Duration;

const TIMEOUT: Duration = Duration::from_secs(2);

#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Metrics {
    pub predicted_tok_s: Option<f64>,
    pub prompt_tok_s: Option<f64>,
    pub processing: u32,
    pub deferred: u32,
}

/// Prometheus text from `/metrics`. Needs llama-server to be started with `--metrics`.
pub async fn metrics(http: &reqwest::Client, origin: &str) -> Result<Metrics, String> {
    let response = http
        .get(format!("{origin}/metrics"))
        .timeout(TIMEOUT)
        .send()
        .await
        .map_err(|error| format!("llama-server did not answer: {error}"))?;
    if !response.status().is_success() {
        return Err("llama-server was started without --metrics".to_owned());
    }
    let text = response.text().await.map_err(|error| error.to_string())?;
    Ok(parse_metrics(&text))
}

fn parse_metrics(text: &str) -> Metrics {
    let value = |name: &str| {
        text.lines()
            .filter_map(|line| line.strip_prefix("llamacpp:")?.strip_prefix(name))
            .find_map(|rest| rest.strip_prefix(' ')?.trim().parse::<f64>().ok())
    };
    // Gauges are whole numbers; the speeds are zero until the first request has finished.
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let count = |name: &str| value(name).map_or(0, |value| value as u32);
    Metrics {
        predicted_tok_s: value("predicted_tokens_seconds").filter(|speed| *speed > 0.0),
        prompt_tok_s: value("prompt_tokens_seconds").filter(|speed| *speed > 0.0),
        processing: count("requests_processing"),
        deferred: count("requests_deferred"),
    }
}

/// Whether any slot is working on a request, from `/slots`. The fallback when `/metrics` is off.
/// `None` means the server did not answer, so it is not running.
pub async fn slot_busy(http: &reqwest::Client, origin: &str) -> Option<bool> {
    let slots: serde_json::Value = http
        .get(format!("{origin}/slots"))
        .timeout(TIMEOUT)
        .send()
        .await
        .ok()?
        .json()
        .await
        .ok()?;
    Some(slots.as_array().is_some_and(|slots| {
        slots
            .iter()
            .any(|slot| slot["is_processing"].as_bool() == Some(true))
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_gauges_llama_server_exposes() {
        let text = "# HELP llamacpp:prompt_tokens_seconds Average prompt throughput in tokens/s.\n\
                    llamacpp:prompt_tokens_seconds 612.5\n\
                    llamacpp:predicted_tokens_seconds 29.4\n\
                    llamacpp:requests_processing 1\n\
                    llamacpp:requests_deferred 2\n";
        assert_eq!(
            parse_metrics(text),
            Metrics {
                predicted_tok_s: Some(29.4),
                prompt_tok_s: Some(612.5),
                processing: 1,
                deferred: 2,
            }
        );
        assert_eq!(
            parse_metrics("llamacpp:predicted_tokens_seconds 0\n").predicted_tok_s,
            None
        );
    }
}
