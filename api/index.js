/**
 * Vercel Serverless Function HLS Proxy
 * Optimized for resilience and bot-detection bypass.
 */

const USER_AGENTS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:122.0) Gecko/20100101 Firefox/122.0',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1'
];

export default async function handler(req, res) {
  const { url: targetUrl } = req.query;

  if (!targetUrl) {
    return res.status(400).send('Missing URL');
  }

  const decodedUrl = decodeURIComponent(targetUrl);
  let urlObj;
  try {
    urlObj = new URL(decodedUrl);
  } catch (e) {
    return res.status(400).send('Invalid target URL');
  }

  // Set CORS headers
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', '*');
  res.setHeader('Access-Control-Expose-Headers', '*');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  try {
    const range = req.headers.range;
    
    // Parse custom headers from the URL if present
    const headersParam = urlObj.searchParams.get('headers');
    let customHeaders = {};
    if (headersParam) {
      try {
        customHeaders = JSON.parse(headersParam);
      } catch (e) {
        console.error('Failed to parse headers:', e);
      }
    }

    const isFlixierStream = decodedUrl.includes('b-cdn.net') ||
      decodedUrl.includes('hexa') ||
      decodedUrl.includes('flixer') ||
      decodedUrl.includes('.workers.dev') ||
      decodedUrl.includes('vodvidl.site');

    // Randomize User-Agent for each request to avoid fingerprinting
    const randomUA = USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];

    const headers = {
      'User-Agent': randomUA,
      'Accept': '*/*',
      'Accept-Language': 'en-US,en;q=0.9',
      'Cache-Control': 'no-cache',
      'Pragma': 'no-cache',
      'Sec-Fetch-Dest': decodedUrl.includes('.m3u8') ? 'empty' : 'video',
      'Sec-Fetch-Mode': 'cors',
      'Sec-Fetch-Site': 'cross-site',
    };

    // Intelligent Referer/Origin derivation
    if (isFlixierStream) {
      headers['Referer'] = 'https://vidlink.pro/';
      headers['Origin'] = 'https://vidlink.pro';
    } else if (customHeaders.referer) {
      headers['Referer'] = customHeaders.referer;
      if (customHeaders.origin) headers['Origin'] = customHeaders.origin;
    } else if (req.headers.referer && !req.headers.referer.includes(req.headers.host)) {
      // Forward client's referer if it's not the proxy itself
      headers['Referer'] = req.headers.referer;
    } else {
      // Fallback to origin of the target URL
      headers['Referer'] = urlObj.origin + '/';
    }

    if (range) {
      headers['Range'] = range;
    }

    // Forward any other non-sensitive headers from the client
    const ignoredHeaders = ['host', 'connection', 'sec-ch-ua', 'sec-ch-ua-mobile', 'sec-ch-ua-platform', 'user-agent', 'referer', 'origin'];
    for (const [key, value] of Object.entries(req.headers)) {
      if (!ignoredHeaders.includes(key.toLowerCase()) && !headers[key]) {
        headers[key] = value;
      }
    }

    const response = await fetch(decodedUrl, { 
      headers,
      redirect: 'follow'
    });

    if (!response.ok && response.status !== 206) {
      const errorText = await response.text().catch(() => 'No body');
      return res.status(response.status).send(`Upstream error ${response.status}: ${errorText.substring(0, 500)}`);
    }

    const contentType = response.headers.get('content-type') || '';
    const isManifest = contentType.includes('mpegurl') ||
      contentType.includes('application/x-mpegURL') ||
      decodedUrl.includes('.m3u8');

    const isSubtitleUrl =
      decodedUrl.includes('.vtt') ||
      decodedUrl.includes('.srt') ||
      decodedUrl.includes('format=srt') ||
      decodedUrl.includes('format=vtt') ||
      decodedUrl.includes('format%3Dsrt') ||
      decodedUrl.includes('format%3Dvtt') ||
      decodedUrl.includes('/subtitles/');
    const isSubtitleContent = isSubtitleUrl || contentType.includes('text/vtt');

    if (isManifest || isSubtitleContent) {
      let text = await response.text();
      const baseUrl = new URL(decodedUrl);

      if (isManifest) {
        const protocol = req.headers['x-forwarded-proto'] || 'http';
        const host = req.headers.host;
        const proxyUrlBase = `${protocol}://${host}/?url=`;

        // Enhanced manifest rewriting
        // Captures segments, sub-manifests, and encryption keys
        const lines = text.split('\n');
        const rewrittenLines = lines.map(line => {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith('#EXT-X-VERSION') || trimmed.startsWith('#EXT-X-ALLOW-CACHE')) return line;

          const resolveUrl = (uri) => {
            try {
              const resolved = new URL(uri, baseUrl);
              // Maintain query parameters from original request if needed
              return resolved.href;
            } catch (e) {
              return uri;
            }
          };

          // Rewrite URI= tags (used in keys, sub-manifests, subtitles)
          if (trimmed.includes('URI=')) {
            return line.replace(/URI="([^"]+)"/g, (match, uri) => {
              const absoluteUri = resolveUrl(uri);
              return `URI="${proxyUrlBase}${encodeURIComponent(absoluteUri)}"`;
            });
          }

          // Rewrite segment and playlist URLs
          if (!trimmed.startsWith('#')) {
            const absoluteUri = resolveUrl(trimmed);
            return `${proxyUrlBase}${encodeURIComponent(absoluteUri)}`;
          }

          return line;
        });

        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        return res.status(200).send(rewrittenLines.join('\n'));
      }

      res.setHeader('Content-Type', 'text/vtt');
      res.setHeader('Cache-Control', 'public, max-age=3600');
      return res.status(200).send(text);
    }

    // Response header sanitization
    const responseHeaders = response.headers;
    const safeHeaders = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'cache-control', 'expires'];
    
    for (const [key, value] of responseHeaders.entries()) {
      if (safeHeaders.includes(key.toLowerCase())) {
        res.setHeader(key, value);
      }
    }

    // Ensure long-term caching for segments
    if (!isManifest && !isSubtitleContent) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    }

    // Stream the body for better performance and lower memory usage
    // Vercel's fetch returns a Body object that can be streamed
    const reader = response.body.getReader();
    
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(value);
    }
    
    return res.end();

  } catch (error) {
    console.error('Proxy failed:', error);
    if (!res.headersSent) {
      return res.status(500).send('Proxy failed');
    }
    return res.end();
  }
}
