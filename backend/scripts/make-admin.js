// Makes an existing account an admin (or a normal user again):
//   npm run make-admin -- someone@example.com
//   npm run make-admin -- someone@example.com user
import { connectDb, disconnectDb } from '../src/config/db.js';
import { User } from '../src/models/index.js';

const [email, role = 'admin'] = process.argv.slice(2);
if (!email || !['admin', 'user'].includes(role)) {
  console.error('Usage: npm run make-admin -- <email> [admin|user]');
  process.exit(1);
}
await connectDb();
const user = await User.findOne({ email: email.toLowerCase().trim() });
if (!user) console.error(`No account with the email ${email}. Sign up in the app first.`);
else { user.role = role; await user.save(); console.log(`${user.email} is now ${role === 'admin' ? 'an admin' : 'a normal user'}.`); }
await disconnectDb();
process.exit(user ? 0 : 1);
