export interface JwtUserPayload {
  sub: string;
  username: string;
  roles: string[];
  permissions: string[];
  /** Set for logins of a payroll company: they can only use /empresa-pagos. */
  empresaId?: number;
  /** Set for logins linked to a seller. See esVendedor. */
  comercialId?: number;
}

export const ROLES_VENDEDOR = ['VENDEDOR', 'COMERCIAL', 'ASESOR', 'ASESOR COMERCIAL'];
export const soloRolesVendedor = (roles: string[] = []) => roles.every((r) => ROLES_VENDEDOR.includes(r.trim().toUpperCase()));

/** Sellers only see their own credits: a login linked to a seller, or one whose every role is a seller role (linked or not). */
export const esVendedor = (user?: Pick<JwtUserPayload, 'comercialId' | 'roles'>) =>
  Boolean(user && (user.comercialId || (user.roles?.length && soloRolesVendedor(user.roles))));

export interface SecurityUserProfile {
  id: number;
  username: string;
  fullName: string;
  email: string;
  phone: string;
  identification: string;
  roles: string[];
  permissions: string[];
  /** Logged in with a temporary password: the apps ask for a new one before anything else. */
  debeCambiarContrasena: boolean;
}
