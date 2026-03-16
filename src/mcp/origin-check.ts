/**
 * Validates whether an Origin header value should be allowed to connect.
 *
 * Browsers always send an Origin header on WebSocket upgrades and
 * cross-origin HTTP requests. CLI tools (like Claude Code) do not.
 *
 * Allowed origins:
 *   - localhost / 127.0.0.1 / [::1] (with any port or scheme)
 *   - "null" (some CLI environments send this)
 *
 * Everything else is rejected to prevent drive-by attacks from
 * malicious websites (CVE-2025-52882, CVE-2025-49596).
 */

const LOCALHOST_PATTERN =
	/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

export function isAllowedOrigin(origin: string): boolean {
	if (!origin || origin === "null") return true;
	return LOCALHOST_PATTERN.test(origin);
}
