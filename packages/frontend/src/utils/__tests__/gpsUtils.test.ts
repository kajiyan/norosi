import { haversineDistance } from '../gpsUtils';

describe('haversineDistance', () => {
  it('stays finite for near-antipodal points (rounding pushed the term above 1 → NaN)', () => {
    const d = haversineDistance(
      { latitude: 0.791919, longitude: 139.7654 },
      { latitude: -0.791919, longitude: -40.2346 },
    );
    expect(d).toBeCloseTo(Math.PI * 6371000, -3); // half the circumference
  });
});
