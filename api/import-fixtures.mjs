import { timingSafeEqual } from 'node:crypto';
import { importFixtures } from '../scripts/fixture-import.mjs';

export default async function handler(request, response) {
  const expected = process.env.CRON_SECRET;
  if (!expected || expected.length < 16) return response.status(503).json({ error: 'Cron is not configured.' });
  const actual = Buffer.from(request.headers.authorization ?? '');
  const token = Buffer.from(`Bearer ${expected}`);
  if (request.method !== 'GET' || actual.length !== token.length || !timingSafeEqual(actual, token)) {
    return response.status(401).end();
  }
  const group = request.query.group;
  if (group !== 'a' && group !== 'b') return response.status(400).json({ error: 'Invalid league group.' });
  try {
    const report = await importFixtures({ privateKey: process.env.REGISTRAR_KEY, group });
    return response.status(report.errors.length || report.deferred > 0 ? 502 : 200).json(report);
  } catch (error) {
    console.error(error.shortMessage ?? error.message);
    return response.status(503).json({ error: 'Fixture import failed. See deployment logs.' });
  }
}
