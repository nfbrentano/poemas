// App Check das functions públicas. Só recusa quando APP_CHECK_ENFORCE=true (functions/.env).

const verifyWithAdmin = (token) => require("firebase-admin/app-check").getAppCheck().verifyToken(token);

async function passesAppCheck(req, { enforce = process.env.APP_CHECK_ENFORCE === "true", verify = verifyWithAdmin } = {}) {
  if (!enforce) return true;
  const token = req.headers?.["x-firebase-appcheck"];
  if (!token) return false;
  try {
    await verify(String(token));
    return true;
  } catch {
    return false;
  }
}

module.exports = { passesAppCheck };
