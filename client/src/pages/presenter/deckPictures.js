// The Sales Presenter's own decking pictures, for the Deck calculator's
// answers (Kyle, 30/12/2026): the categories under Landscaping › Decking
// (Kwila, Garapa, Hopea, the pine, the composite), and anything one level
// further in, with the products in Decking itself as well. Each is
// { id, name, image }. Nothing set up, or not reachable: an empty list, and
// the calculator draws its own.

const named = (list, re) => (list || []).find(x => re.test(String(x.name || '')));

export async function loadDeckingPictures(api) {
  try {
    const { data: sections } = await api.get('/presenter/sections');
    const land = named(sections, /landscap/i);
    if (!land) return [];
    const { data: subs } = await api.get(`/presenter/sections/${land.id}/subcategories`);
    const decking = named(subs, /deck/i);
    if (!decking) return [];
    const out = [];
    const keep = x => { if (x?.image_base64) out.push({ id: x.id, name: x.name, image: x.image_base64 }); };
    keep(decking);
    const [kids, products] = await Promise.all([
      api.get(`/presenter/subcategories/${decking.id}/subcategories`).then(r => r.data || []).catch(() => []),
      api.get(`/presenter/subcategories/${decking.id}/products`).then(r => r.data || []).catch(() => []),
    ]);
    kids.forEach(keep);
    const grand = await Promise.all(kids.filter(k => k.child_count > 0).map(k =>
      api.get(`/presenter/subcategories/${k.id}/subcategories`).then(r => r.data || []).catch(() => [])));
    grand.flat().forEach(keep);
    products.forEach(keep);
    return out;
  } catch {
    return [];
  }
}
