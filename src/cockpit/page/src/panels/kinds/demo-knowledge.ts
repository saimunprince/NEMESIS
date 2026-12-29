// Demo data for the Knowledge window, ported from Acts.cs Demo("knowledge") (what the cockpit shows with --alone).
// the cockpit looks for assets/demo/gandhi.jpg and leaves the picture out when it isn't there. The web cockpit bundles its own
// picture instead (demo-knowledge.svg, a spinning wheel drawn for this demo, no photograph), so the window shows how a picture
// breaks the glass. Pass another URL as `image`, or null to leave the picture out as the cockpit does.
import { factItem, type FactItem } from './scene';
import art from './demo-knowledge.svg?raw';
import { S } from '../../strings';

// Inline, so it loads the same from the dev server, a built page and Electron's file:// page, and never taints the canvas.
const picture = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(art);

export function demoKnowledge(image: string | null = picture): { Demo: boolean; Title: string; Line_: string; Image: string | null; Facts: FactItem[]; Source: string; Credit: string } {
  return {
    Demo: true, Title: S.demo.knowledge.title, Line_: S.demo.knowledge.line, Image: image,
    Facts: S.demo.knowledge.facts.map(([l, v]) => factItem(l, v)),
    Source: S.demo.knowledge.source, Credit: image === picture ? S.demoPictureCredit : S.demo.knowledge.credit,
  };
}
