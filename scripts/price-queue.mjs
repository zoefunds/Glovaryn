import { QueueClient } from '@vercel/queue';
import { inPlayEnabled, inPlayWindow } from './in-play-publisher.mjs';
import { queueRegion } from './worker-release.mjs';

export const priceQueue = new QueueClient({ region: queueRegion });
export const pricingTopic = 'glovaryn-fresh-fixture-prices';
export const inPlayInterval = 30;
const roundedSlot = time => Math.ceil(time / inPlayInterval) * inPlayInterval;

export function inPlaySeedSlots(fixtures, now) {
  return [...new Set(fixtures.flatMap(fixture => {
    const kickoff = Number(fixture.kickoff);
    return kickoff + inPlayWindow <= now || kickoff > now + 172800 ? [] : [roundedSlot(Math.max(kickoff, now))];
  }))].sort((a, b) => a - b);
}

function slotMessage(slot, now) {
  const delaySeconds = Math.max(0, slot - now);
  return { payload: { slot }, idempotencyKey: `in-play-${slot}`, delaySeconds,
    retentionSeconds: delaySeconds + 120 };
}

export async function scheduleInPlay(fixtures) {
  if (!inPlayEnabled()) return 0;
  const now = Math.floor(Date.now() / 1000);
  const slots = inPlaySeedSlots(fixtures, now);
  for (let i = 0; i < slots.length; i += 48) {
    const results = await priceQueue.sendBatch(pricingTopic, slots.slice(i, i + 48).map(slot => slotMessage(slot, now)));
    if (results.some(result => result.status === 'failed')) throw new Error('Queue rejected an in-play monitoring slot.');
  }
  return slots.length;
}

export async function scheduleNextInPlaySlot(previous) {
  const now = Math.floor(Date.now() / 1000);
  const slot = Math.max(previous + inPlayInterval, roundedSlot(now + 1));
  const { payload, ...options } = slotMessage(slot, now);
  await priceQueue.send(pricingTopic, payload, options);
}

export async function handOffInPlaySlot(previous, destination) {
  const now = Math.floor(Date.now() / 1000);
  const slot = Math.max(previous, roundedSlot(now - inPlayInterval + 1));
  const { payload, ...options } = slotMessage(slot, now);
  await destination.send(pricingTopic, payload, options);
}

export function validInPlaySlot(slot) {
  return Number.isSafeInteger(slot) && slot > 0 && slot % inPlayInterval === 0;
}
