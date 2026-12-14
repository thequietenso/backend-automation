import { isEmail } from 'class-validator';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';
import { validateEnvironment } from '../environment.js';
import { hashPassword } from '../auth/password.js';
import { secureInput } from './secure-input.js';
async function bootstrap(): Promise<void> {
  let prisma: PrismaClient | undefined;
  try {
    const args = process.argv.slice(2);
    if (args.length !== 3 || args[0] !== '--confirm-create-admin' || args[1] !== '--email'
      || !args[2] || args[2].length > 254 || !isEmail(args[2]) || !process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Explicit TTY invocation required');
    const config = validateEnvironment(process.env);
    let password = await secureInput('Password: '), confirmation = await secureInput('Confirm password: ');
    if (password !== confirmation) throw new Error('Confirmation mismatch');
    const passwordHash = await hashPassword(password); password = ''; confirmation = '';
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: config.databaseUrl, connectionTimeoutMillis: 5000 }) });
    // Create only. Never promote, reset, overwrite or re-enable an existing account.
    await prisma.user.create({ data: { email: args[2].toLowerCase(), passwordHash, role: 'admin', disabled: false }, select: { id: true } });
    process.stdout.write('Admin created\n');
  } catch {
    process.stderr.write('Admin bootstrap refused or failed; no account details disclosed\n'); process.exitCode = 1;
  } finally { await prisma?.$disconnect(); }
}
void bootstrap();
