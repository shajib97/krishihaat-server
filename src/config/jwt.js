export const JWT_ISSUER = "urn:krishihaat:auth";
export const JWT_AUDIENCE = "urn:krishihaat:api";
export const JWT_LIFETIME_SECONDS = 5 * 60;
export const JWT_TOKEN_USE = "api-access";

export const roles = ["buyer", "operator", "admin"];
export function isRole(role) {
  return roles.includes(role);
}
