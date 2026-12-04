const encoder = new TextEncoder();
const hex = buffer => Array.from(new Uint8Array(buffer), v=>v.toString(16).padStart(2,'0')).join('');
export const roles = ['admin','manager','supervisor','technician','viewer'];
export async function sha(value) {
  return hex(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
}
export async function passwordHash(password, salt) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({
    name:'PBKDF2', salt:encoder.encode(salt), iterations:100000, hash:'SHA-256'
  }, key, 256));
}
// Bind the capacity check in the same write statement as the new account.
// Multiple requests cannot each consume the same last available seat.
export async function provisionUser(db, company, fields) {
  const id=crypto.randomUUID(), salt=crypto.randomUUID();
  const hash=await passwordHash(fields.password,salt);
  const result=await db.prepare(`INSERT INTO users(id,name,email,password_hash,salt,role,company_id,username)
    SELECT ?,?,?,?,?,?,c.id,? FROM companies c WHERE c.id=? AND (
      SELECT COUNT(*) FROM users u WHERE u.company_id=c.id AND u.disabled_at IS NULL
    ) < c.seat_limit`).bind(id,fields.name,fields.email,hash,salt,fields.role,fields.username,company).run();
  return result.meta.changes ? id : null;
}
export const validNewPassword = p=>typeof p==='string'&&p.length>=12&&p.length<=128&&p.trim().length>=12;
export const isConstraint = error=>/UNIQUE constraint failed|SQLITE_CONSTRAINT/i.test(String(error?.message||''));
