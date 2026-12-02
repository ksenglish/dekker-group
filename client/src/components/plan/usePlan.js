import { useState, useCallback, useMemo } from 'react';
import { shapesOf, activeIdOf, withShapes } from './planShapes';

// The drawing a calculator is working on.
//
// Normally its own: open the Urban fence calculator in the Sales Presenter and
// the plan starts empty and belongs to it. But a drawing saved on a job is a
// drawing in its own right — somebody measured a back yard with it — and when
// a calculator is pointed at one of those, the two have to be the same plan
// rather than two copies that drift apart the moment a wall is moved.
//
// So a calculator takes `plan` and `onPlanChange` when somebody else owns the
// drawing, and keeps its own when nobody does. Everything below that line is
// identical either way, which is the point: there is one fence calculator, not
// one for the presenter and another for the job.

const EMPTY = { points: [], closed: false, objects: [] };

const settle = (next, now) => (typeof next === 'function' ? next(now) : next);

export default function usePlan(plan, onPlanChange) {
  const [own, setOwn] = useState(EMPTY);
  const controlled = !!plan && typeof onPlanChange === 'function';
  // Memoised because the shapes are worked out from it: a fresh object every
  // render would be a fresh shape list every render, and every calculator
  // that holds one would recompute its whole takeoff on every keystroke
  // anywhere on the page.
  const current = useMemo(
    () => (controlled ? { ...EMPTY, ...plan } : own), [controlled, plan, own]);

  const setPlan = useCallback(next => {
    if (controlled) onPlanChange(settle(next, { ...EMPTY, ...plan }));
    else setOwn(now => ({ ...EMPTY, ...settle(next, now) }));
  }, [controlled, onPlanChange, plan]);

  // One field at a time, because that is how the calculators already read:
  // setPoints(ps => setTurnAt(ps, i, 90)) and the rest.
  //
  // Writing a field writes it to the active shape as well, so the shape list
  // and the fields everything else reads cannot drift apart. withShapes does
  // that: it takes the list and mirrors the active one back out.
  const part = useCallback((key, next) => {
    setPlan(now => {
      const merged = { ...now, [key]: settle(next, now[key]) };
      const list = shapesOf(now);
      const id = activeIdOf(now, list);
      return withShapes(merged, list.map(s => (s.id === id
        ? { ...s, points: merged.points, closed: merged.closed, objects: merged.objects }
        : s)), id);
    });
  }, [setPlan]);

  // The other outlines on the same ground. A calculator still works on one —
  // its maths is about a single shape — but the drawing it is working on is
  // allowed to have the rest of the site on it.
  const shapes = useMemo(() => shapesOf(current), [current]);
  const activeId = useMemo(() => activeIdOf(current, shapes), [current, shapes]);
  const setShapes = useCallback((list, id) => {
    setPlan(now => withShapes(now, list, id));
  }, [setPlan]);

  // What RunPlanner hands back when it has been drawn on: the active shape,
  // whole. Anything the patch leaves out is kept, so an onChange that says
  // nothing about the gates does not take them off.
  const setActiveShape = useCallback(patch => {
    setPlan(now => {
      const list = shapesOf(now);
      const id = activeIdOf(now, list);
      return withShapes(now, list.map(s => (s.id === id ? { ...s, ...patch } : s)), id);
    });
  }, [setPlan]);

  return useMemo(() => ({
    points: current.points || [],
    closed: !!current.closed,
    objects: current.objects || [],
    shapes,
    activeId,
    setShapes,
    setActiveShape,
    setPlan,
    setPoints: next => part('points', next),
    setClosed: next => part('closed', next),
    setObjects: next => part('objects', next),
  }), [current.points, current.closed, current.objects, shapes, activeId,
    setShapes, setActiveShape, setPlan, part]);
}
