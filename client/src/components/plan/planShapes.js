// A drawing made of more than one shape.
//
// A plan used to be one chain of corners: `{ points, closed, objects }`. That
// is fine for a fence, and wrong for a site — a house, a deck off the back of
// it and a shed down the section are three separate outlines, and there is no
// line that joins them. Drawn as one chain they had to be, because the only
// place a new wall could start was wherever the last one finished.
//
// So a plan now carries `shapes`, and one of them is active. Everything that
// reads a plan — the calculators, planGeometry, the saved SVG — still reads
// `points`/`closed`/`objects`, which are kept as a mirror of the active shape.
// That is deliberate: a drawing saved before today has no `shapes` at all, and
// one saved today has to keep opening in a calculator that knows nothing about
// them.

const rid = () => `s${Math.random().toString(36).slice(2, 9)}`;

export const newShape = () => ({ id: rid(), points: [], closed: false, objects: [] });

const asShape = (s, i) => ({
  id: s?.id || `s${i}`,
  points: Array.isArray(s?.points) ? s.points : [],
  closed: !!s?.closed,
  objects: Array.isArray(s?.objects) ? s.objects : [],
});

/**
 * Every shape in a plan, including a plan from before there could be more
 * than one — which is read as the single shape it is.
 */
export function shapesOf(plan) {
  const list = Array.isArray(plan?.shapes) ? plan.shapes : null;
  if (list && list.length) return list.map(asShape);
  return [asShape({
    points: plan?.points, closed: plan?.closed, objects: plan?.objects,
  }, 0)];
}

/** Which shape is being drawn on. The last one, unless the plan says otherwise. */
export function activeIdOf(plan, shapes) {
  const list = shapes || shapesOf(plan);
  const want = plan?.active;
  if (list.some(s => s.id === want)) return want;
  return list[list.length - 1]?.id;
}

/**
 * A plan carrying all its shapes, with the active one mirrored into the
 * points/closed/objects that everything else has always read.
 *
 * Call this rather than setting `shapes` by hand: the mirror going stale is
 * the one way this can quietly break, because nothing would complain — the
 * calculator would just work on the shape somebody stopped drawing on.
 */
export function withShapes(plan, shapes, activeId) {
  const list = shapes.length ? shapes.map(asShape) : [newShape()];
  const id = list.some(s => s.id === activeId) ? activeId : list[list.length - 1].id;
  const act = list.find(s => s.id === id);
  return {
    ...plan,
    shapes: list,
    active: id,
    points: act.points,
    closed: act.closed,
    objects: act.objects,
  };
}

/** The shapes with something actually drawn on them. */
export const drawnShapes = shapes => shapes.filter(s => s.points.length > 0);

/** Is there anything at all in this plan? */
export const planIsDrawn = plan => shapesOf(plan).some(s => s.points.length > 0);
