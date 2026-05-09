import express from 'express';
import handler from './api/index.js';

const app = express();
const port = 3001;

app.get('/api', handler);
app.get('/', handler);

app.listen(port, () => {
  console.log(`HLS Proxy listening at http://localhost:${port}`);
  console.log(`Test URL: http://localhost:${port}/?url=https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8`);
});
