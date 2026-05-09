'use strict';

const USER_AGENTS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:122.0) Gecko/20100101 Firefox/122.0',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1'
];

exports.handler = async function (event, context) {
  const params = event.queryStringParameters || {};
  const targetUrl = params.url;

  // CORS preflight
  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Expose-Headers': '*',
  };

  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 200, headers: corsHeaders, body: '' };
  }

  if (!targetUrl) {
    return { statusCode: 400, headers: corsHeaders, body: 'Missing URL' };
  }

  let decodedUrl;
  let urlObj;
  try {
    decodedUrl = decodeURIComponent(targetUrl);
    urlObj = new URL(decodedUrl);
  } catch (e) {
    return { statusCode: 400, headers: corsHeaders, body: 'Invalid target URL' };
  }

  try {
    const randomUA = USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];

    const isFlixierStream = decodedUrl.includes('b-cdn.net') ||
      decodedUrl.includes('hexa') ||
      decodedUrl.includes('flixer') ||
      decodedUrl.includes('.workers.dev') ||
      decodedUrl.includes('vodvidl.site');

    const headersParam = urlObj.searchParams.get('headers');
    let customHeaders = {};
    if (headersParam) {
      try { customHeaders = JSON.parse(headersParam); } catch (e) {}
    }

    const fetchHeaders = {
      'User-Agent': randomUA,
      'Accept': '*/*',
      'Accept-Language': 'en-US,en;q=0.9',
      'Cache-Control': 'no-cache',
      'Pragma': 'no-cache',
      'Sec-Fetch-Dest': decodedUrl.includes('.m3u8') ? 'empty' : 'video',
      'Sec-Fetch-Mode': 'cors',
      'Sec-Fetch-Site': 'cross-site',
    };

    if (isFlixierStream) {
      fetchHeaders['Referer'] = 'https://vidlink.pro/';
      fetchHeaders['Origin'] = 'https://vidlink.pro';
    } else if (customHeaders.referer) {
      fetchHeaders['Referer'] = customHeaders.referer;
      if (customHeaders.origin) fetchHeaders['Origin'] = customHeaders.origin;
    } else {
      fetchHeaders['Referer'] = urlObj.origin + '/';
    }

    if (event.headers && event.headers['range']) {
      fetchHeaders['Range'] = event.headers['range'];
    }

    const response = await fetch(decodedUrl, { headers: fetchHeaders, redirect: 'follow' });

    if (!response.ok && response.status !== 206) {
      const errorText = await response.text().catch(() => 'No body');
      return {
        statusCode: response.status,
        headers: corsHeaders,
        body: `Upstream error ${response.status}: ${errorText.substring(0, 500)}`
      };
    }

    const contentType = response.headers.get('content-type') || '';
    const isManifest = contentType.includes('mpegurl') ||
      contentType.includes('application/x-mpegURL') ||
      decodedUrl.includes('.m3u8');
    const isVtt = decodedUrl.includes('.vtt') || contentType.includes('text/vtt');

    if (isManifest || isVtt) {
      let text = await response.text();
      const baseUrl = new URL(decodedUrl);

      if (isManifest) {
        // Build the proxy base URL from the Netlify event
        const proto = event.headers['x-forwarded-proto'] || 'https';
        const host = event.headers['host'] || event.headers['x-forwarded-host'];
        const proxyUrlBase = `${proto}://${host}/.netlify/functions/proxy?url=`;

        const lines = text.split('\n');
        const rewritten = lines.map(line => {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith('#EXT-X-VERSION') || trimmed.startsWith('#EXT-X-ALLOW-CACHE')) return line;

          const resolveUrl = (uri) => {
            try { return new URL(uri, baseUrl).href; } catch (e) { return uri; }
          };

          if (trimmed.includes('URI=')) {
            return line.replace(/URI="([^"]+)"/g, (match, uri) => {
              return `URI="${proxyUrlBase}${encodeURIComponent(resolveUrl(uri))}"`;
            });
          }

          if (!trimmed.startsWith('#')) {
            return `${proxyUrlBase}${encodeURIComponent(resolveUrl(trimmed))}`;
          }

          return line;
        });

        return {
          statusCode: 200,
          headers: {
            ...corsHeaders,
            'Content-Type': 'application/vnd.apple.mpegurl',
            'Cache-Control': 'no-cache, no-store, must-revalidate',
          },
          body: rewritten.join('\n'),
        };
      }

      return {
        statusCode: 200,
        headers: {
          ...corsHeaders,
          'Content-Type': 'text/vtt',
          'Cache-Control': 'public, max-age=3600',
        },
        body: text,
      };
    }

    // Binary / segment response - read as ArrayBuffer
    const buffer = await response.arrayBuffer();
    const base64 = Buffer.from(buffer).toString('base64');

    const safeResponseHeaders = { ...corsHeaders };
    const allowed = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'cache-control'];
    response.headers.forEach((value, key) => {
      if (allowed.includes(key.toLowerCase())) safeResponseHeaders[key] = value;
    });
    safeResponseHeaders['Cache-Control'] = 'public, max-age=31536000, immutable';

    return {
      statusCode: response.status,
      headers: safeResponseHeaders,
      body: base64,
      isBase64Encoded: true,
    };

  } catch (error) {
    console.error('Proxy failed:', error);
    return { statusCode: 500, headers: corsHeaders, body: 'Proxy failed: ' + error.message };
  }
};
