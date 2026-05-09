import serverless from 'serverless-http';
import handler from './index.js';

// serverless-http 4.0.0 can wrap a raw (req, res) handler without an Express app
// and it handles the adaptation of Node.js http objects for the serverless platform.
export const handler = serverless(handler);
