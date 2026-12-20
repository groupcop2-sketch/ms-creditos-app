const ROLES_VENDEDOR = ['VENDEDOR', 'COMERCIAL', 'ASESOR', 'ASESOR COMERCIAL'];
export const soloRolesVendedor = (roles = []) => roles.every((r) => ROLES_VENDEDOR.includes(r.trim().toUpperCase()));
/** Sellers only see their own credits: a login linked to a seller, or one whose every role is a seller role (linked or not). */
export const esVendedor = (user) => Boolean(user && (user.comercialId || (user.roles?.length && soloRolesVendedor(user.roles))));
