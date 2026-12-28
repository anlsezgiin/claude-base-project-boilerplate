import {
  Inject,
  Injectable,
  InternalServerErrorException,
} from '@nestjs/common';
import { and, eq, sql, type AnyColumn } from 'drizzle-orm';
import { DATABASE_TOKENS } from '../database.tokens';
import type { DrizzleDB } from '../database.types';
import { users } from '../schema/user.schema';
import type { User } from '../types/user-select.type';
import type { NewUser } from '../types/user-insert.type';
import { UpsertOAuthUser } from '../types';

@Injectable()
export class UserRepository {
  constructor(
    @Inject(DATABASE_TOKENS.DRIZZLE) private readonly db: DrizzleDB,
  ) {}

  async findByEmail(email: string): Promise<User | undefined> {
    const [row] = await this.db
      .select()
      .from(users)
      .where(eq(users.email, email))
      .limit(1);
    return row;
  }

  async findById(id: number): Promise<User | undefined> {
    const [row] = await this.db
      .select()
      .from(users)
      .where(eq(users.id, id))
      .limit(1);
    return row;
  }

  async updateNames(
    id: number,
    names: Pick<Partial<User>, 'firstName' | 'lastName'>,
  ): Promise<User | undefined> {
    const [row] = await this.db
      .update(users)
      .set(names)
      .where(eq(users.id, id))
      .returning();
    return row;
  }

  /** Rows of other tables go with it through `onDelete: 'cascade'`. */
  async deleteById(id: number): Promise<void> {
    await this.db.delete(users).where(eq(users.id, id));
  }

  async markEmailVerified(id: number): Promise<void> {
    await this.db
      .update(users)
      .set({ emailVerified: true })
      .where(eq(users.id, id));
  }

  /** Changes the password only while the checked hash is still stored, and ends every session. */
  async replacePassword(
    id: number,
    currentHash: string,
    nextHash: string,
  ): Promise<boolean> {
    const rows = await this.db
      .update(users)
      .set({ password: nextHash, refreshToken: null })
      .where(and(eq(users.id, id), eq(users.password, currentHash)))
      .returning({ id: users.id });
    return rows.length > 0;
  }

  async create(data: NewUser): Promise<User | undefined> {
    const [row] = await this.db.insert(users).values(data).returning();
    return row;
  }

  async upsertOAuthUser(data: UpsertOAuthUser): Promise<User> {
    // Someone else may have made an unverified row, so nothing of it stays. One statement, so no race.
    const keepIfVerified = (column: AnyColumn) =>
      sql`case when ${users.emailVerified} then ${column} else null end`;
    const sent = (column: AnyColumn) =>
      sql`nullif(excluded.${sql.identifier(column.name)}, '')`;
    // A matching email links the existing account to this provider.
    // The user can change the names, so a stored name wins. A sent picture replaces the old one.
    const [user] = await this.db
      .insert(users)
      .values(data)
      .onConflictDoUpdate({
        target: users.email,
        set: {
          provider: data.provider,
          providerId: data.providerId,
          emailVerified: true,
          password: keepIfVerified(users.password),
          refreshToken: keepIfVerified(users.refreshToken),
          picture: sql`coalesce(${sent(users.picture)}, ${keepIfVerified(users.picture)})`,
          firstName: sql`coalesce(${keepIfVerified(users.firstName)}, ${sent(users.firstName)})`,
          lastName: sql`coalesce(${keepIfVerified(users.lastName)}, ${sent(users.lastName)})`,
        },
      })
      .returning();
    if (!user) throw new InternalServerErrorException('Failed to create user');
    return user;
  }

  /** Swaps the stored refresh token hash only if it still matches, so one token never rotates twice. */
  async rotateRefreshToken(
    id: number,
    currentHash: string,
    nextHash: string,
  ): Promise<boolean> {
    const rows = await this.db
      .update(users)
      .set({ refreshToken: nextHash })
      .where(and(eq(users.id, id), eq(users.refreshToken, currentHash)))
      .returning({ id: users.id });
    return rows.length > 0;
  }

  async updateRefreshToken(
    id: number,
    refreshToken: string | null,
  ): Promise<void> {
    await this.db.update(users).set({ refreshToken }).where(eq(users.id, id));
  }

  /** Stores the refresh token hash only while the password hash is still the checked one. */
  async updateRefreshTokenIfPassword(
    id: number,
    passwordHash: string,
    refreshToken: string,
  ): Promise<boolean> {
    const rows = await this.db
      .update(users)
      .set({ refreshToken })
      .where(and(eq(users.id, id), eq(users.password, passwordHash)))
      .returning({ id: users.id });
    return rows.length > 0;
  }

  async updatePassword(email: string, passwordHash: string): Promise<void> {
    await this.db
      .update(users)
      .set({ password: passwordHash })
      .where(eq(users.email, email));
  }
}
