/**
 * Seed: super_admin, admin, inspector, sample seller/buyer + 2 ACTIVE listings.
 * Idempotent — re-running keeps the same accounts.
 */
import { PrismaClient, Role, UserStatus, KycStatus, ListingStatus } from '@prisma/client';
import { hashPassword } from '../src/lib/argon2.js';

const prisma = new PrismaClient();

const SEED_SUPER_PWD = process.env.SEED_SUPER_PWD ?? 'SuperAdmin#2026';
const SEED_ADMIN_PWD = process.env.SEED_ADMIN_PWD ?? 'Admin#2026';
const SEED_INSPECTOR_PWD = process.env.SEED_INSPECTOR_PWD ?? 'Inspector#2026';
const SEED_USER_PWD = process.env.SEED_USER_PWD ?? 'User#2026';

async function hash(pw: string): Promise<string> {
  return hashPassword(pw);
}

async function upsertUser(args: {
  phone: string;
  fullName: string;
  password: string;
  role: Role;
  status?: UserStatus;
  kyc?: KycStatus;
}) {
  const passwordHash = await hash(args.password);
  return prisma.user.upsert({
    where: { phone: args.phone },
    update: {},
    create: {
      phone: args.phone,
      fullName: args.fullName,
      passwordHash,
      role: args.role,
      status: args.status ?? UserStatus.ACTIVE,
      kycStatus: args.kyc ?? KycStatus.APPROVED,
    },
  });
}

async function upsertListing(args: {
  id: string;
  sellerId: bigint;
  brand: string;
  model: string;
  year: number;
  vin: string;
  mileage: number;
  location: string;
  floodDate: Date;
  floodDepthCm: number;
  severity: 'low' | 'medium' | 'high';
  minPrice: bigint;
  listPrice: bigint;
  originalPrice: bigint;
  description: string;
}) {
  return prisma.listing.upsert({
    where: { id: args.id },
    update: {},
    create: {
      id: args.id,
      sellerId: args.sellerId,
      brand: args.brand,
      model: args.model,
      year: args.year,
      vin: args.vin,
      mileage: args.mileage,
      transmission: 'AT',
      fuel: 'gasoline',
      location: args.location,
      floodDate: args.floodDate,
      floodDepthCm: args.floodDepthCm,
      floodLocation: args.location,
      severity: args.severity,
      damage: { engine: 'minor', interior: 'mild' },
      repairs: ['ECU reset', 'Engine flush', 'Interior detail'],
      inspectionScore: 78,
      description: args.description,
      minPrice: args.minPrice,
      listPrice: args.listPrice,
      originalPrice: args.originalPrice,
      status: ListingStatus.ACTIVE,
      publishedAt: new Date(),
    },
  });
}

async function main() {
  const superAdmin = await upsertUser({
    phone: '84900000001',
    fullName: 'Super Admin',
    password: SEED_SUPER_PWD,
    role: Role.SUPER_ADMIN,
  });

  const admin = await upsertUser({
    phone: '84900000002',
    fullName: 'Admin',
    password: SEED_ADMIN_PWD,
    role: Role.ADMIN,
  });

  const inspector = await upsertUser({
    phone: '84900000003',
    fullName: 'Inspector One',
    password: SEED_INSPECTOR_PWD,
    role: Role.INSPECTOR,
  });

  const seller = await upsertUser({
    phone: '84900000010',
    fullName: 'Seller Demo',
    password: SEED_USER_PWD,
    role: Role.SELLER,
  });

  const buyer = await upsertUser({
    phone: '84900000020',
    fullName: 'Buyer Demo',
    password: SEED_USER_PWD,
    role: Role.BUYER,
  });

  await upsertListing({
    id: 'XN-2026-0001',
    sellerId: seller.id,
    brand: 'Toyota',
    model: 'Vios',
    year: 2018,
    vin: 'JT2BF22K1W0123451',
    mileage: 78000,
    location: 'Hà Nội',
    floodDate: new Date('2024-09-10'),
    floodDepthCm: 60,
    severity: 'medium',
    minPrice: 250_000_000n,
    listPrice: 285_000_000n,
    originalPrice: 480_000_000n,
    description: 'Xe ngập ngang yên xe — đã đại tu, ECU reset, vệ sinh nội thất.',
  });

  await upsertListing({
    id: 'XN-2026-0002',
    sellerId: seller.id,
    brand: 'Honda',
    model: 'City',
    year: 2020,
    vin: 'JHMGE8H51AC123452',
    mileage: 42000,
    location: 'TP. HCM',
    floodDate: new Date('2024-10-02'),
    floodDepthCm: 35,
    severity: 'low',
    minPrice: 320_000_000n,
    listPrice: 355_000_000n,
    originalPrice: 560_000_000n,
    description: 'Xe ngập nhẹ phần gầm, đã thay nhớt + kiểm tra điện toàn bộ.',
  });

  // eslint-disable-next-line no-console
  console.log('seed:done', {
    superAdmin: superAdmin.id.toString(),
    admin: admin.id.toString(),
    inspector: inspector.id.toString(),
    seller: seller.id.toString(),
    buyer: buyer.id.toString(),
  });
}

main()
  .catch((err) => {
    // eslint-disable-next-line no-console
    console.error('seed:error', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
