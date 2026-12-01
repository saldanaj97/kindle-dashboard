// Tap navigation for the Kindle. Each screen response carries an `x-nav`
// header listing the screen's tap areas in screen pixels:
//
//   x-nav: trade-plans:48,224,976,359;market-summary:48,607,976,359
//
// One entry per area, `target:x,y,width,height`, separated by `;`. The target
// is a screen name (or `home`); the Kindle fetches /screen/<target>.png when a
// tap lands inside the area. Areas never overlap. Navigation is a GET of
// another screen, so a tap can never trigger an action (standing rule 2).

export interface NavArea {
  target: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The Home screen's name in routes and in `x-nav`. */
export const HOME = "home";

/** Names allowed as a target: the same pattern the screen route accepts. */
export const NAV_TARGET = /^[a-z0-9-]+$/;

export function formatNav(areas: NavArea[]): string {
  return areas
    .map((a) => {
      if (!NAV_TARGET.test(a.target)) throw new Error(`bad nav target ${a.target}`);
      const nums = [a.x, a.y, a.width, a.height].map((n) => Math.round(n));
      return `${a.target}:${nums.join(",")}`;
    })
    .join(";");
}

export function parseNav(header: string): NavArea[] {
  return header
    .split(";")
    .filter(Boolean)
    .map((entry) => {
      const m = entry.match(/^([a-z0-9-]+):(\d+),(\d+),(\d+),(\d+)$/);
      if (!m) throw new Error(`bad nav entry ${entry}`);
      return { target: m[1]!, x: Number(m[2]), y: Number(m[3]), width: Number(m[4]), height: Number(m[5]) };
    });
}

/** The area a tap at (x, y) lands in, or null. */
export function hitTest(areas: NavArea[], x: number, y: number): NavArea | null {
  return areas.find((a) => x >= a.x && x < a.x + a.width && y >= a.y && y < a.y + a.height) ?? null;
}
