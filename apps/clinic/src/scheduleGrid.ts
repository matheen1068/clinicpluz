import type { ConsultationQueueItem } from './consultationApi.ts';

// Empty cards do not assert that a doctor is available.

function clinicClock(startAt: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(startAt));
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? '';
  return `${part('hour')}:${part('minute')}`;
}

export function doctorDaySlots(items: ConsultationQueueItem[], times: string[]) {
  const byTime = new Map<string, ConsultationQueueItem[]>();
  for (const item of items) {
    const time = clinicClock(item.startAt);
    byTime.set(time, [...(byTime.get(time) ?? []), item]);
  }
  const slots = times.map((time) => ({ time, visits: byTime.get(time) ?? [] }));
  const outside = items.filter((item) => !times.includes(clinicClock(item.startAt)))
    .sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt));
  return { slots, outside };
}
