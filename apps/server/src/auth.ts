import { SignJWT, jwtVerify } from 'jose';
import type { User } from '@walkie/protocol';

/**
 * Device sessions: staff pick a name and role, the server hands back a signed
 * token. A real deployment would sign in through the care home's identity
 * provider instead (see docs/ARCHITECTURE.md).
 */
export class Auth {
  private readonly key: Uint8Array;

  constructor(secret: string) {
    this.key = new TextEncoder().encode(secret);
  }

  sign(user: User): Promise<string> {
    return new SignJWT({ name: user.name })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(user.id)
      .setIssuedAt()
      .setExpirationTime('30d')
      .sign(this.key);
  }

  /** Returns the user id in a valid token, or null. */
  async verify(token: string): Promise<string | null> {
    try {
      const { payload } = await jwtVerify(token, this.key, { algorithms: ['HS256'] });
      return payload.sub ?? null;
    } catch {
      return null;
    }
  }
}
