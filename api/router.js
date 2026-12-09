// api/router.js
import manageUserHandler from './_lib/manage-user.js';
import inventoryAlertHandler from './_lib/inventory-alert.js';

const ROUTES = {
  'manage-user': manageUserHandler,
  'inventory-alert': inventoryAlertHandler
};

export default async function handler(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const routeName =
    url.searchParams.get('route') ||
    url.pathname.replace(/^\/api\/?/, '').split('/')[0];

  const targetHandler = ROUTES[routeName];
  if (!targetHandler) {
    return res.status(404).json({ error: `Route "${routeName}" not found.` });
  }

  return targetHandler(req, res);
}