// A list whose rows are each a view of their own: a row that reads the same as when it was last drawn is not built again.
import { View, div } from "gpui-kit";

// shortcut: a list is never taken out of LISTS, so each panel opened keeps its last rows; take it out once a view can tell it is closed.
const LISTS = new Map();
class Row extends View {
  init({ list, key }) { this.row = LISTS.get(list)?.get(key); }
  render() { return this.row?.build() ?? div(); }
}

export class Rows {
  constructor(cx) {
    this.gen = 0; // counts the times no row's view could be kept
    this.parts = new Map(); // key -> { build, sig: what its view shows, next: what it should, view, used }
    const list = `${Date.now()}-${LISTS.size}`;
    LISTS.set(list, this.parts);
    // Views can't be made or told to draw while the list is being drawn: it is done right after.
    this.wake = () => { this.woken = true; this.resume?.(); };
    cx.spawn(async cx => {
      for (let failed = 0; failed < 3;) {
        while (!this.woken) await new Promise(resume => { this.resume = resume; });
        this.woken = false;
        try {
          const made = [];
          for (const view of this.lost?.splice(0) ?? []) try { view.release(); } catch {}
          for (const [key, part] of this.parts) {
            if (!part.used) { part.view?.release(); this.parts.delete(key); }
            else if (!part.view) made.push([part, cx.new(Row, { list, key }), part.next, key]);
            else if (part.sig !== part.next) { cx.notify(part.view); part.sig = part.next; }
          }
          // A turn that fails takes the views it made with it: they are shown from the next turn on.
          if (made.length) await cx.sleep(0);
          // A drawing in the meantime may have let go of its row: its view is released, not kept.
          for (const [part, view, sig, key] of made) if (this.parts.get(key) === part) Object.assign(part, { view, sig }); else view.release();
          // An icon or image that loads after a view's first frame shows only when it is drawn again.
          // Only a view still listed: telling a released one to draw fails the turn, and Herdr then releases what that turn made.
          if (made.length) cx.timer.after(500, cx => { for (const [part, view, , key] of made) if (this.parts.get(key) === part && part.view === view) cx.notify(view); });
        } catch {
          // Whatever went wrong, no view is trusted: all are drawn in place, and made again.
          failed++;
          for (const part of this.parts.values()) try { part.view?.release(); } catch {}
          this.parts.clear(); this.gen++;
          cx.notify();
        }
      }
      this.wake = null;
    });
  }

  // Around one drawing of the list.
  // `all`: what every row shows. A change in it draws them all again.
  begin(all) {
    // The last drawing threw before end(), maybe at a view Herdr had released: this one draws every row in place, and they are made again.
    if (this.drawing) { this.lost = [...this.lost ?? [], ...[...this.parts.values()].map(p => p.view).filter(Boolean)]; this.parts.clear(); this.gen++; }
    this.drawing = true;
    const same = all === this.all; this.all = all;
    if (!same) this.gen++;
    for (const part of this.parts.values()) { part.used = false; if (!same) part.sig = undefined; }
    this.due = false;
  }
  end() { this.drawing = false; if (this.lost?.length) this.due = true; if (this.due) return this.wake?.(); for (const part of this.parts.values()) if (!part.used) return this.wake?.(); }

  // Draws `draw()`, which asks for rows. Herdr can release a row's view while it is kept here, and mounting one then
  // throws: `draw` runs again with every row drawn in place, and the views are made again.
  guard(draw) {
    try { return draw(); } catch (e) {
      if (!String(e?.message).includes("has been released")) throw e;
      this.lost = [...this.lost ?? [], ...[...this.parts.values()].map(p => p.view).filter(Boolean)];
      this.parts.clear(); this.gen++;
      return draw();
    }
  }

  // A row's view, once it shows what `sig` (a string) says; until then (one frame) the row is drawn in place.
  row(key, sig, build) {
    if (!this.wake) return build();
    let part = this.parts.get(key);
    if (part?.used) return build(); // asked for twice: a view can be shown once
    if (!part) this.parts.set(key, part = {});
    part.used = true; part.next = sig; part.build = build;
    if (part.view && part.sig === sig) return part.view;
    this.due = true;
    return build();
  }
}
