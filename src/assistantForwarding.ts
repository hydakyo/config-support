// Every prefix here belongs to the same root VDOM / VRF 0. A path is evidence
// from the declared connected and static routes, not an observation of the FIB.
export interface Ipv4Range {
  first: number;
  last: number;
}

export interface ForwardingRoute extends Ipv4Range {
  kind: 'connected' | 'static';
  port: string;
  label: string;
  gateway?: string;
}

interface ForwardingSegment extends Ipv4Range {
  route?: ForwardingRoute;
}

// Only fully parsed work orders may be retained for a scoped conversational repair.
export class ForwardingConflict extends Error {}

export function ipv4Text(ip: number) {
  return [24, 16, 8, 0].map(shift => (ip >>> shift) & 255).join('.');
}

// Split at prefix boundaries, including holes. On each resulting interval the
// best prefix is constant. The live set has at most two entries per prefix length
// because the service compiler rejects duplicate routes of the same kind.
export function forwardingSegments(routes: readonly ForwardingRoute[]): ForwardingSegment[] {
  const boundaries = new Map<number, { add: ForwardingRoute[]; remove: ForwardingRoute[] }>();
  function boundary(ip: number) {
    let events = boundaries.get(ip);
    if (!events) {
      events = { add: [], remove: [] };
      boundaries.set(ip, events);
    }
    return events;
  }
  boundary(0);
  boundary(2 ** 32);
  for (const route of routes) {
    boundary(route.first).add.push(route);
    boundary(route.last + 1).remove.push(route);
  }
  const points = [...boundaries.keys()].sort((a, b) => a - b);
  const active = new Set<ForwardingRoute>();
  const segments: ForwardingSegment[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const first = points[i], last = points[i + 1] - 1;
    const events = boundaries.get(first)!;
    for (const route of events.remove) active.delete(route);
    for (const route of events.add) active.add(route);
    let best: ForwardingRoute | undefined;
    for (const route of active) {
      const size = route.last - route.first;
      if (!best || size < best.last - best.first ||
          (size === best.last - best.first && route.kind === 'connected')) best = route;
    }
    const previous = segments.at(-1);
    if (previous && previous.route === best) previous.last = last;
    else segments.push({ first, last, route: best });
  }
  return segments;
}

// An address object may contain a more specific route, even if its first/last
// addresses use the requested port. Check every intervening slice.
export function verifyForwardingPath(table: readonly ForwardingSegment[], range: Ipv4Range, port: string, context: string) {
  const evidence = new Set<string>();
  for (const { first, last, route } of table) {
    if (first > range.last) break;
    if (last < range.first) continue;
    const address = ipv4Text(Math.max(first, range.first));
    if (!route) throw new ForwardingConflict(context + ' · Chưa có route cho ' + address + ' trong VRF 0. Cần subnet kết nối trực tiếp hoặc static route qua ' + port + '.');
    if (route.port !== port) throw new ForwardingConflict(context + ' · ' + address + ' chọn ' + route.label + ' qua ' + route.port + ' trong VRF 0. Đối chiếu lại đường đi đã yêu cầu qua ' + port + '.');
    evidence.add(route.label);
  }
  return context + ' → ' + port + ' qua ' + [...evidence].join(', ');
}
