import { config } from "../config.ts";

/** City centres = mean of the dataset's restaurant coordinates; used when a user gives only a city. */
export const CITIES: Record<string, { lat: number; lng: number }> = {
  Bengaluru: { lat: 12.968, lng: 77.5871 },
  Chennai: { lat: 13.0689, lng: 80.2747 },
  Delhi: { lat: 28.6225, lng: 77.2146 },
  Hyderabad: { lat: 17.3892, lng: 78.4804 },
  Mumbai: { lat: 19.059, lng: 72.8782 },
  Pune: { lat: 18.5116, lng: 73.8745 },
};

const ALIASES: Record<string, string> = { bangalore: "Bengaluru", bombay: "Mumbai", madras: "Chennai", "new delhi": "Delhi" };

export function canonicalCity(input: string | undefined): string | null {
  const s = (input ?? "").trim().toLowerCase();
  return ALIASES[s] ?? Object.keys(CITIES).find((c) => c.toLowerCase() === s) ?? null;
}

export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

/** ETA = prep time + travel at 20 km/h (3 minutes per km). */
export const travelMinutes = (from: { lat: number; lng: number }, to: { lat: number; lng: number }) =>
  Math.ceil(distanceKm(from, to) * 3);

export function withinHours(openHours: string, now = new Date()): boolean {
  const ist = new Date(now.getTime() + 5.5 * 3600_000);
  const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  const [open, close] = openHours.split("-").map((t) => {
    const [h, m] = t.split(":").map(Number);
    return h! * 60 + m!;
  }) as [number, number];
  return close > open ? mins >= open && mins < close : mins >= open || mins < close;
}

export const acceptingOrders = (r: { is_open: boolean; open_hours: string }) =>
  r.is_open && (!config.enforceOpenHours || withinHours(r.open_hours));
