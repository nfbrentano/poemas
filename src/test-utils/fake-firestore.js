// Firestore em memória, com o mínimo da API do Admin SDK usada pelas functions (só para testes).

export function createFakeDb(seed = {}) {
  const store = new Map();
  Object.entries(seed).forEach(([col, docs]) => {
    Object.entries(docs).forEach(([id, data]) => store.set(`${col}/${id}`, { ...data }));
  });
  let autoId = 0;
  let queue = Promise.resolve(); // transações em série, como o Firestore garante

  const docRef = (path) => ({
    id: path.split('/').pop(),
    path,
    get: async () => snapshot(path),
    update: async (data) => {
      if (!store.has(path)) throw new Error(`Documento inexistente: ${path}`);
      store.set(path, { ...store.get(path), ...data });
    },
    create: async (data) => {
      if (store.has(path)) throw Object.assign(new Error('ALREADY_EXISTS'), { code: 6 });
      store.set(path, { ...data });
    },
    delete: async () => { store.delete(path); },
    collection: (name) => collectionRef(`${path}/${name}`)
  });

  const snapshot = (path) => ({
    id: path.split('/').pop(),
    exists: store.has(path),
    data: () => (store.has(path) ? { ...store.get(path) } : undefined),
    ref: docRef(path)
  });

  const children = (col) => [...store.keys()]
    .filter(key => key.startsWith(`${col}/`) && !key.slice(col.length + 1).includes('/'))
    .map(snapshot);

  const querySnapshot = (docs) => ({ docs, size: docs.length, forEach: (cb) => docs.forEach(cb) });

  const OPERATORS = {
    '==': (a, b) => a === b,
    '>': (a, b) => typeof a === typeof b && a > b
  };

  const collectionRef = (col) => ({
    doc: (id) => docRef(`${col}/${id}`),
    add: async (data) => {
      autoId += 1;
      store.set(`${col}/auto${autoId}`, { ...data });
      return docRef(`${col}/auto${autoId}`);
    },
    where: (field, op, value) => ({
      get: async () => querySnapshot(children(col).filter(d => OPERATORS[op](d.data()[field], value)))
    }),
    get: async () => querySnapshot(children(col))
  });

  return {
    collection: collectionRef,
    runTransaction: (fn) => {
      const run = queue.then(() => fn({
        get: (ref) => ref.get(),
        update: (ref, data) => store.set(ref.path, { ...store.get(ref.path), ...data })
      }));
      queue = run.catch(() => {});
      return run;
    },
    read: (col, id) => store.get(`${col}/${id}`),
    list: (col) => children(col).map(d => d.data())
  };
}
