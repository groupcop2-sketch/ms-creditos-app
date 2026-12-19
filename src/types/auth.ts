export interface JwtUserPayload {
  sub: string;
  username: string;
  roles: string[];
  permissions: string[];
  /** Set for logins of a payroll company: they can only use /empresa-pagos. */
  empresaId?: number;
  /** Set for logins of a seller: they can only use /vendedor. */
  comercialId?: number;
}

export interface SecurityUserProfile {
  id: number;
  username: string;
  fullName: string;
  email: string;
  phone: string;
  identification: string;
  roles: string[];
  permissions: string[];
}
