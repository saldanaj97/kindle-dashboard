import { SCREEN_SIZE } from "../config";
import { describeClosed, describeReason, regularSessionStatus } from "../freshness";
import type { NavArea } from "../nav";
import { FONT, h, renderPng, type Node } from "../render";
import {
  BLACK,
  CONTENT_WIDTH,
  DATA_LINE_H,
  FOOTER_H,
  HEADER_BOTTOM,
  HEADER_RULE,
  PAD,
  PAD_BOTTOM,
  PAD_TOP,
  TITLE_H,
  WHITE,
  ageSuffix,
  formatTime,
  marketClosedNotice,
  rule,
} from "./frame";
import type { Tile } from "./tiles";

// Home: one tile per screen, stacked full width. Each tile is a tap area
// that opens its screen. Tile positions come from the constants below, and
// so do the tap areas in `homeNav`, so the picture and the tap map can't drift.

const TILES_MARGIN = 24;
const TILE_GAP = 20;
const TILE_BORDER = 6;
const TILE_PAD_Y = 14;
const TILE_PAD_X = 24;
const FOOTER_MARGIN = 20;

const TILES_TOP = HEADER_BOTTOM + TILES_MARGIN;
const TILES_BOTTOM = SCREEN_SIZE.height - PAD_BOTTOM - FOOTER_H - FOOTER_MARGIN;

/** Height of each tile when Home shows `count` tiles. */
export function tileHeight(count: number): number {
  return Math.floor((TILES_BOTTOM - TILES_TOP - TILE_GAP * (count - 1)) / count);
}

/** Tap areas: each tile opens its screen. */
export function homeNav(tiles: Pick<Tile, "screen">[]): NavArea[] {
  const tileH = tileHeight(tiles.length);
  return tiles.map((t, i) => ({
    target: t.screen,
    x: PAD,
    y: TILES_TOP + i * (tileH + TILE_GAP),
    width: CONTENT_WIDTH,
    height: tileH,
  }));
}

/** One line that never wraps; text that doesn't fit ends in an ellipsis. */
function oneLine(style: Record<string, string | number>, text: string): Node {
  return h({ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", flexShrink: 0, ...style }, text);
}

function inverted(style: Record<string, string | number>, text: string): Node {
  return oneLine({ background: BLACK, color: WHITE, padding: "0 12px", ...style }, text);
}

function tileNode(tile: Tile, height: number, first: boolean, timeZone: string): Node {
  const inner = CONTENT_WIDTH - 2 * TILE_BORDER - 2 * TILE_PAD_X;
  const reason = tile.freshness.reasons[0];
  return h(
    {
      flexDirection: "column",
      width: CONTENT_WIDTH,
      height,
      border: `${TILE_BORDER}px solid ${BLACK}`,
      padding: `${TILE_PAD_Y}px ${TILE_PAD_X}px`,
      marginTop: first ? TILES_MARGIN : TILE_GAP,
      flexShrink: 0,
      overflow: "hidden",
    },
    h(
      { justifyContent: "space-between", alignItems: "center", height: 48, flexShrink: 0 },
      oneLine({ fontSize: 38, fontWeight: 700, lineHeight: "48px" }, tile.title.toUpperCase()),
      tile.freshness.stale ? inverted({ fontSize: 34, fontWeight: 700, lineHeight: "44px" }, "STALE") : null,
    ),
    tile.alarm
      ? inverted({ fontSize: 54, fontWeight: 700, lineHeight: "66px", height: 66, marginTop: 10, maxWidth: inner }, tile.status)
      : oneLine({ fontSize: 54, fontWeight: 700, lineHeight: "66px", height: 66, marginTop: 10, maxWidth: inner }, tile.status),
    ...tile.lines
      .slice(0, 2)
      .map((line) => oneLine({ fontSize: 34, lineHeight: "44px", height: 44, maxWidth: inner }, line)),
    h({ flexGrow: 1 }),
    // Rule 5: every tile prints its data time, and why it is stale.
    tile.freshness.stale && reason
      ? oneLine({ fontSize: 28, fontWeight: 700, lineHeight: "36px", height: 36, maxWidth: inner }, `STALE: ${describeReason(reason)}`)
      : null,
    oneLine(
      { fontSize: 28, fontWeight: 700, lineHeight: "36px", height: 36, maxWidth: inner },
      `Data as of ${formatTime(tile.asOf, timeZone)}${ageSuffix(tile.freshness)}`,
    ),
  );
}

export interface HomeInput {
  tiles: Tile[];
  now: Date;
  timeZone: string;
}

export function homeNode({ tiles, now, timeZone }: HomeInput): Node {
  const session = regularSessionStatus(now);
  const tileH = tileHeight(tiles.length);
  return h(
    {
      flexDirection: "column",
      width: "100%",
      height: "100%",
      background: WHITE,
      color: BLACK,
      fontFamily: FONT,
      padding: `${PAD_TOP}px ${PAD}px ${PAD_BOTTOM}px`,
    },
    h(
      { justifyContent: "space-between", alignItems: "center", height: TITLE_H, flexShrink: 0 },
      h({ fontSize: 68, fontWeight: 700, lineHeight: 1.1 }, "DASHBOARD"),
      session === "open" ? null : marketClosedNotice(describeClosed(session)),
    ),
    h(
      { fontSize: 36, fontWeight: 700, height: DATA_LINE_H, marginTop: 8, marginBottom: 16, flexShrink: 0 },
      formatTime(now.toISOString(), timeZone),
    ),
    rule(HEADER_RULE),
    ...tiles.map((t, i) => tileNode(t, tileH, i === 0, timeZone)),
    h({ flexGrow: 1 }),
    rule(4),
    h(
      { justifyContent: "space-between", fontSize: 26, height: 30, marginTop: 12, flexShrink: 0 },
      h({}, "Display only"),
      h({}, "Tap a tile to open it"),
    ),
  );
}

export function renderHome(input: HomeInput): Promise<Uint8Array> {
  return renderPng(homeNode(input));
}
