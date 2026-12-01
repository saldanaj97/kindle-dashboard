import { BLACK, CONTENT_WIDTH, bodyHeight, emptyBody, estimateLines, rule } from "./frame";
import { h, type Child, type Node } from "../render";

export interface DailyCheckPayload {
  schema_version: 1;
  as_of: string;
  status: "ok" | "attention" | "failed";
  headline: string;
  error?: string;
  memory?: { added?: number; updated?: number; total?: number };
  needs_decision?: string[];
  open_setup?: string[];
  done?: string[];
}

export const STATUS_LABEL: Record<DailyCheckPayload["status"], string> = {
  ok: "ALL CLEAR",
  attention: "NEEDS YOU",
  failed: "RUN FAILED",
};

// Layout sizes. Heights are fixed so the body can budget space exactly.
const STATUS_H = 5 * 2 + 8 * 2 + 46; // border, padding, one line
const STATUS_MARGIN = 18;
const HEADLINE_SIZE = 50;
const HEADLINE_LINE_H = 58;
const HEADLINE_MARGIN = 18;
const ERROR_SIZE = 32;
const ERROR_LINE_H = 41;
const ERROR_BOX = 5 * 2 + 10 * 2; // border, padding
const ERROR_MARGIN = 18;
const RULE_GAP = 4 + 4; // rule and the gap under it
const SECTION_SIZE = 30;
const SECTION_H = 40;
const SECTION_MARGIN = 16;
const ITEM_SIZE = 34;
const ITEM_LINE_H = 44;
const ITEM_GAP = 8;
const BULLET_W = 34;
const MORE_H = ITEM_GAP + ITEM_LINE_H;

export interface SectionLayout {
  key: "needs_decision" | "open_setup" | "done";
  title: string;
  items: string[];
  shown: number;
  hidden: number;
}

export interface DailyCheckLayout {
  headlineLines: number;
  errorLines: number;
  sections: SectionLayout[];
}

const SECTIONS = [
  { key: "needs_decision", title: "Needs your decision" },
  { key: "open_setup", title: "Open setup items" },
  { key: "done", title: "Done by the run" },
] as const;

function memoryLine(m: DailyCheckPayload["memory"]): string | null {
  if (!m) return null;
  const parts: string[] = [];
  if (m.added !== undefined) parts.push(`+${m.added} new`);
  if (m.updated !== undefined) parts.push(`${m.updated} updated`);
  if (m.total !== undefined) parts.push(`${m.total} total`);
  return parts.length ? parts.join(" · ") : null;
}

const itemHeight = (text: string) =>
  ITEM_GAP + estimateLines(text, ITEM_SIZE, CONTENT_WIDTH - BULLET_W, 0.5) * ITEM_LINE_H;

/**
 * Decides what fits. Sections keep their order (decisions first); each
 * section shows the items that fit and a "+ N more" line for the rest, and
 * every later non-empty section keeps room for its header and that line, so
 * a long list never hides a whole section. "Needs your decision" always
 * shows, saying "None" when empty.
 */
export function dailyCheckLayout(payload: DailyCheckPayload, bannerShown: boolean): DailyCheckLayout {
  const headlineLines = Math.min(2, estimateLines(payload.headline, HEADLINE_SIZE, CONTENT_WIDTH, 0.58));
  const errorLines =
    payload.status === "failed" && payload.error
      ? Math.min(3, estimateLines(payload.error, ERROR_SIZE, CONTENT_WIDTH - ERROR_BOX, 0.5))
      : 0;

  let room =
    bodyHeight(bannerShown) -
    (STATUS_H + STATUS_MARGIN) -
    (headlineLines * HEADLINE_LINE_H + HEADLINE_MARGIN) -
    (errorLines ? ERROR_BOX + errorLines * ERROR_LINE_H + ERROR_MARGIN : 0) -
    RULE_GAP;

  const present = SECTIONS.map(({ key, title }) => ({ key, title, items: payload[key] ?? [] })).filter(
    (s) => s.items.length > 0 || s.key === "needs_decision",
  );
  const minHeight = (s: { items: string[] }) => SECTION_MARGIN + SECTION_H + (s.items.length ? MORE_H : 0);

  const sections: SectionLayout[] = [];
  present.forEach((s, idx) => {
    const reserved = present.slice(idx + 1).reduce((sum, later) => sum + minHeight(later), 0);
    let budget = room - reserved - SECTION_MARGIN - SECTION_H;
    let shown = 0;
    for (let i = 0; i < s.items.length; i++) {
      const needMore = i + 1 < s.items.length;
      const hgt = itemHeight(s.items[i]!);
      if (hgt + (needMore ? MORE_H : 0) > budget) break;
      budget -= hgt;
      shown++;
    }
    const hidden = s.items.length - shown;
    room -= SECTION_MARGIN + SECTION_H + s.items.slice(0, shown).reduce((sum, t) => sum + itemHeight(t), 0) + (hidden ? MORE_H : 0);
    sections.push({ ...s, shown, hidden });
  });
  return { headlineLines, errorLines, sections };
}

function statusBox(status: DailyCheckPayload["status"]): Node {
  // Failed is inverted so it reads from across the room; the others are outlined.
  const failed = status === "failed";
  return h(
    {
      border: `5px solid ${BLACK}`,
      background: failed ? BLACK : "#ffffff",
      color: failed ? "#ffffff" : BLACK,
      padding: "8px 20px",
      height: STATUS_H,
      alignItems: "center",
      flexShrink: 0,
    },
    h({ fontSize: 40, fontWeight: 700, lineHeight: "46px" }, STATUS_LABEL[status]),
  );
}

function item(text: string, bold = false): Node {
  return h(
    { fontSize: ITEM_SIZE, lineHeight: `${ITEM_LINE_H}px`, marginTop: ITEM_GAP, flexShrink: 0, fontWeight: bold ? 700 : 400 },
    h({ fontWeight: 700, width: BULLET_W, flexShrink: 0 }, bold ? "" : "•"),
    h({ flexGrow: 1, flexShrink: 1, flexBasis: 0 }, text),
  );
}

export function dailyCheckBody(payload: DailyCheckPayload | null, bannerShown: boolean): Child {
  if (!payload) return emptyBody("Waiting for the first daily check");
  const layout = dailyCheckLayout(payload, bannerShown);
  const memory = memoryLine(payload.memory);

  const children: Child[] = [
    h(
      { alignItems: "center", justifyContent: "space-between", marginBottom: STATUS_MARGIN, flexShrink: 0 },
      statusBox(payload.status),
      memory
        ? h(
            { flexDirection: "column", alignItems: "flex-end", marginLeft: 24, height: STATUS_H, justifyContent: "center", overflow: "hidden" },
            h({ fontSize: 24, fontWeight: 700, height: 28 }, "MEMORY"),
            // Worst case "+999 new · 999 updated · 99999 total" fits on one line beside the status box.
            h({ fontSize: 30, fontWeight: 700, height: 36 }, memory),
          )
        : null,
    ),
    h(
      {
        fontSize: HEADLINE_SIZE,
        fontWeight: 700,
        lineHeight: `${HEADLINE_LINE_H}px`,
        height: layout.headlineLines * HEADLINE_LINE_H,
        marginBottom: HEADLINE_MARGIN,
        overflow: "hidden",
        flexShrink: 0,
      },
      payload.headline,
    ),
  ];
  if (layout.errorLines) {
    children.push(
      h(
        {
          border: `5px solid ${BLACK}`,
          padding: "10px 16px",
          fontSize: ERROR_SIZE,
          lineHeight: `${ERROR_LINE_H}px`,
          height: ERROR_BOX + layout.errorLines * ERROR_LINE_H,
          marginBottom: ERROR_MARGIN,
          overflow: "hidden",
          flexShrink: 0,
        },
        payload.error!,
      ),
    );
  }
  children.push(rule(4));

  for (const s of layout.sections) {
    const count = s.items.length;
    children.push(
      h(
        { fontSize: SECTION_SIZE, fontWeight: 700, height: SECTION_H, marginTop: SECTION_MARGIN, alignItems: "flex-end", flexShrink: 0 },
        `${s.title.toUpperCase()} · ${count === 0 ? "NONE" : count}`,
      ),
    );
    children.push(...s.items.slice(0, s.shown).map((t) => item(t)));
    if (s.hidden > 0) children.push(item(`+ ${s.hidden} more not shown`, true));
  }

  return h({ flexDirection: "column", height: "100%", overflow: "hidden" }, ...children);
}
