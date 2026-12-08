import { describe, expect, it } from 'vitest';
import { applyEvent, buildInitialValues, foldEvents, reducePassValues } from './passValueCalculator';
import { emptyPassValuesMetrics, type PassEvent, type PassValuesSnapshot } from '../schemas/passValues';

const opening = buildInitialValues({ cardType: 'reward', at: '2026-12-01T00:00:00Z' });
const delta = (amount: number, at: string): PassEvent => ({
  type: 'metric_delta', at, payload: { metric: 'pointsBalance', delta: amount },
});

describe('incremental fold conformance', () => {
  it.each([0, 25])('preserves HEAD registration reset semantics after opening with %i points', (points) => {
    const first = buildInitialValues({
      cardType: 'gift_card', purchasedPoints: points, at: '2026-12-01T00:00:00Z',
      expiryRule: { mode: 'specific_date', specificDate: '2027-01-01' }, issuedOn: '2026-12-01',
    });
    const second = buildInitialValues({
      cardType: 'gift_card', purchasedPoints: 7, at: '2026-12-03T00:00:00Z',
    });
    const expected = { metrics: { ...emptyPassValuesMetrics(), giftPoints: 7 }, expiryDate: null as string | null };
    expect(reducePassValues([second, first])).toEqual(expected);
    expect(applyEvent(foldEvents([first]), second)).toEqual(expected);
  });

  it('resets intervening deltas on registration, including equal-instant input order', () => {
    const credit = delta(20, opening.at);
    const expected = { metrics: emptyPassValuesMetrics(), expiryDate: null };
    expect(reducePassValues([credit, opening])).toEqual(expected);
    expect(applyEvent(foldEvents([credit]), opening)).toEqual(expected);
  });

  it('matches a full fold at every chronological prefix without mutating the base', () => {
    const events = [opening, delta(20, '2026-12-02T00:00:00Z'), delta(-7, '2026-12-03T00:00:00Z')];
    let snapshot: PassValuesSnapshot = { metrics: emptyPassValuesMetrics(), expiryDate: null };
    events.forEach((event, index) => {
      const before = structuredClone(snapshot);
      const previous = snapshot;
      snapshot = applyEvent(snapshot, event);
      expect(previous).toEqual(before);
      expect(snapshot).toEqual(foldEvents(events.slice(0, index + 1)));
    });
  });

  it('rejects an overspend consistently on both paths', () => {
    const events = [opening, delta(-1, '2026-12-02T00:00:00Z')];
    expect(() => foldEvents(events)).toThrow();
    expect(() => applyEvent(foldEvents([opening]), events[1]!)).toThrow();
  });

  it('rejects fractional whole-number deltas consistently', () => {
    const event = delta(0.5, '2026-12-02T00:00:00Z');
    expect(() => foldEvents([opening, event])).toThrow();
    expect(() => applyEvent(foldEvents([opening]), event)).toThrow();
  });
});
