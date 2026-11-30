// Web Push sending. VAPID keys are generated on first startup and saved to data/vapid.json.
import fs from 'node:fs';
import path from 'node:path';
import * as webpush from 'web-push';

export function setupVapid(dataDir) {
  const file = path.join(dataDir, 'vapid.json');
  let keys;
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    keys = { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
  } else if (fs.existsSync(file)) {
    keys = JSON.parse(fs.readFileSync(file, 'utf8'));
  } else {
    keys = webpush.generateVAPIDKeys();
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(keys, null, 2), { mode: 0o600 });
  }
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:admin@example.com', keys.publicKey, keys.privateKey);
  return keys.publicKey;
}

/** Sends a notification to every device the user registered. Returns the number of subscriptions that have expired (and should be deleted). */
export async function sendToUser(user, payload) {
  const expired = [];
  let sent = 0;
  await Promise.all(user.subscriptions.map(async (sub) => {
    try {
      await webpush.sendNotification(sub, JSON.stringify(payload), { TTL: 24 * 3600 });
      sent++;
    } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) expired.push(sub.endpoint);
      else console.error('push error', e.statusCode, e.body || e.message);
    }
  }));
  if (expired.length) user.subscriptions = user.subscriptions.filter((s) => !expired.includes(s.endpoint));
  return { sent, expired: expired.length };
}
