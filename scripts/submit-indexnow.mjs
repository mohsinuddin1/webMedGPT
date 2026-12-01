import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

const HOST = process.env.SITE_HOST || 'bloodtesthelp.com';
const KEY = 'd042f8c07df14d48aaf41adbaf6570b7';
const KEY_LOCATION = `https://${HOST}/${KEY}.txt`;
const SITEMAP_LOCAL = path.join(rootDir, 'dist', 'sitemap-0.xml');
const SITEMAP_URL = `https://${HOST}/sitemap-0.xml`;

// Submit to Bing first to warm Microsoft's shared IndexNow key cache, then canonical lowercase IndexNow API.
const ENDPOINTS = [
  'https://www.bing.com/indexnow',
  'https://api.indexnow.org/indexnow',
];

const RETRYABLE_STATUSES = new Set([403, 429, 500, 502, 503, 504]);
const RETRY_DELAYS_MS = [3000, 6000];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function verifyKeyIsLive() {
  console.log(`Checking if key is live at ${KEY_LOCATION}...`);
  try {
    const res = await fetch(KEY_LOCATION, {
      method: 'GET',
      headers: {
        'Cache-Control': 'no-cache',
        'User-Agent': `MedGPT-IndexNow/1.0 (+https://${HOST})`,
      },
    });
    if (!res.ok) {
      console.warn(`⚠️ Key file returned HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}.`);
      return false;
    }
    const text = (await res.text()).trim();
    if (text !== KEY) {
      console.warn(`⚠️ Key file content mismatch! Expected: ${KEY}, got: ${text}`);
      return false;
    }
    console.log(`✓ Key file verified live and matches API key.`);
    return true;
  } catch (err) {
    console.warn(`⚠️ Failed to verify key file online:`, err.message);
    return false;
  }
}

async function getUrlList() {
  let xmlContent = '';
  if (fs.existsSync(SITEMAP_LOCAL)) {
    console.log(`Reading URLs from local sitemap: ${SITEMAP_LOCAL}`);
    xmlContent = fs.readFileSync(SITEMAP_LOCAL, 'utf-8');
  } else {
    console.log(`Local sitemap not found. Fetching from ${SITEMAP_URL}...`);
    const res = await fetch(SITEMAP_URL);
    if (!res.ok) {
      throw new Error(`Failed to fetch sitemap: ${res.status}${res.statusText ? ` ${res.statusText}` : ''}`);
    }
    xmlContent = await res.text();
  }

  const matches = xmlContent.match(/<loc>(.*?)<\/loc>/g) || [];
  const urls = matches.map((m) => m.replace(/<\/?loc>/g, '').trim());
  const uniqueUrls = [...new Set(urls)].filter((u) => u.startsWith(`https://${HOST}`));

  return uniqueUrls;
}

async function submitBatchWithRetry(endpoint, urls) {
  const payload = {
    host: HOST,
    key: KEY,
    keyLocation: KEY_LOCATION,
    urlList: urls,
  };

  let lastResult = null;
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    if (attempt > 0) {
      const waitMs = RETRY_DELAYS_MS[attempt - 1];
      console.log(`Retrying ${endpoint} in ${waitMs / 1000}s (attempt ${attempt + 1}/${RETRY_DELAYS_MS.length + 1})...`);
      await sleep(waitMs);
    }

    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        Accept: 'application/json',
        'User-Agent': `MedGPT-IndexNow/1.0 (+https://${HOST})`,
      },
      body: JSON.stringify(payload),
    });

    const bodyText = (await response.text()).trim();
    const ok = response.ok || response.status === 202;

    lastResult = {
      endpoint,
      status: response.status,
      statusText: response.statusText,
      bodyText,
      ok,
    };

    if (ok || !RETRYABLE_STATUSES.has(response.status)) {
      return lastResult;
    }
  }

  return lastResult;
}

async function main() {
  console.log('=== IndexNow Submission Script ===');
  console.log(`Host: ${HOST}`);
  console.log(`Key: ${KEY}`);
  console.log(`Key Location: ${KEY_LOCATION}`);

  const isLive = await verifyKeyIsLive();
  if (!isLive) {
    console.log('\nNOTE: The key file is not live on production yet.');
    console.log('Once your changes are deployed to Vercel/production, run this script again.\n');
  }

  const urls = await getUrlList();
  console.log(`Total unique URLs to submit: ${urls.length}`);

  if (urls.length === 0) {
    console.error('No URLs found to submit!');
    process.exit(1);
  }

  // IndexNow allows up to 10,000 URLs per request
  const BATCH_SIZE = 10000;
  let anyBatchFailedAllEndpoints = false;

  for (let i = 0; i < urls.length; i += BATCH_SIZE) {
    const batch = urls.slice(i, i + BATCH_SIZE);
    console.log(`\nSubmitting batch ${Math.floor(i / BATCH_SIZE) + 1} (${batch.length} URLs)...`);

    let batchSucceededCount = 0;
    for (const endpoint of ENDPOINTS) {
      try {
        console.log(`Posting to ${endpoint}...`);
        const result = await submitBatchWithRetry(endpoint, batch);
        const statusDesc = result.statusText ? `${result.status} ${result.statusText}` : `${result.status}`;
        const detail = !result.ok && result.bodyText ? ` - ${result.bodyText}` : '';
        console.log(`Response: ${statusDesc} (${result.ok ? 'SUCCESS' : 'FAILED'})${detail}`);
        if (result.ok) {
          batchSucceededCount++;
        }
      } catch (err) {
        console.error(`Error submitting to ${endpoint}:`, err.message);
      }
    }

    if (batchSucceededCount === 0) {
      anyBatchFailedAllEndpoints = true;
    }
  }

  console.log('\n=== Submission Completed ===');
  if (anyBatchFailedAllEndpoints) {
    console.error('All IndexNow endpoints failed for at least one batch.');
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
