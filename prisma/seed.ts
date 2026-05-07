/**
 * Seed: full demo dataset.
 *
 * Idempotent for users + listings (upsert by unique key).
 * Dependent tables (offers, deposits, txns, inspections, blog, notifications)
 * are wiped + recreated each run to keep counts deterministic.
 *
 * Run: `npx prisma db push && npm run seed`
 */
import { randomUUID } from 'node:crypto';
import {
  PrismaClient,
  Role,
  UserStatus,
  KycStatus,
  ListingStatus,
  InspectionRequestStatus,
  OfferStatus,
  DepositStatus,
  TxnStatus,
  DisputeStatus,
} from '@prisma/client';
import { hashPassword } from '../src/lib/argon2.js';

const prisma = new PrismaClient();

const SUPER_PWD = process.env.SEED_SUPER_PWD ?? 'SuperAdmin#2026';
const ADMIN_PWD = process.env.SEED_ADMIN_PWD ?? 'Admin#2026';
const INSPECTOR_PWD = process.env.SEED_INSPECTOR_PWD ?? 'Inspector#2026';
const USER_PWD = process.env.SEED_USER_PWD ?? 'User#2026';

async function upsertUser(args: {
  phone: string;
  fullName: string;
  password: string;
  role: Role;
  status?: UserStatus;
  kyc?: KycStatus;
  email?: string;
}) {
  const passwordHash = await hashPassword(args.password);
  return prisma.user.upsert({
    where: { phone: args.phone },
    update: {},
    create: {
      phone: args.phone,
      email: args.email,
      fullName: args.fullName,
      passwordHash,
      role: args.role,
      status: args.status ?? UserStatus.ACTIVE,
      kycStatus: args.kyc ?? KycStatus.APPROVED,
    },
  });
}

interface ListingSeed {
  id: string;
  sellerPhone: string;
  brand: string;
  model: string;
  year: number;
  vin: string;
  mileage: number;
  transmission: string;
  fuel: string;
  location: string;
  floodDate: string;
  floodDepthCm: number;
  severity: 'low' | 'medium' | 'high';
  damage: Record<string, string>;
  repairs: string[];
  inspectionScore: number;
  description: string;
  minPrice: bigint;
  listPrice: bigint;
  originalPrice: bigint;
  status: ListingStatus;
  warranty?: string;
  imageKeys?: string[];
}

const LISTINGS: ListingSeed[] = [
  {
    id: 'XN-2026-0001', sellerPhone: '84900000010',
    brand: 'Toyota', model: 'Vios', year: 2020, vin: 'JT2BF22K1W0123451',
    mileage: 38000, transmission: 'AT', fuel: 'gasoline',
    location: 'Hà Nội', floodDate: '2024-09-08', floodDepthCm: 45,
    severity: 'medium',
    damage: { engine: 'Không ảnh hưởng', interior: 'Sàn ướt', electrical: 'ECU đã thay', rust: 'Không' },
    repairs: ['Thay ECU', 'Vệ sinh nội thất sâu', 'Thay lọc gió', 'Thay dầu hộp số'],
    inspectionScore: 78,
    description: 'Xe ngập trong trận mưa lớn 8/9/2024, mức nước 45cm tại Hà Đông. Đã kiểm định + sửa chữa tại garage xengap.vn.',
    minPrice: 250_000_000n, listPrice: 285_000_000n, originalPrice: 580_000_000n,
    status: ListingStatus.ACTIVE, warranty: '6 tháng động cơ + hộp số',
    imageKeys: ['listing/202409/01HF1A.jpg', 'listing/202409/01HF1B.jpg'],
  },
  {
    id: 'XN-2026-0002', sellerPhone: '84900000010',
    brand: 'Mazda', model: 'CX-5 Premium', year: 2019, vin: 'JM3KFBCM5K0234567',
    mileage: 52000, transmission: 'AT', fuel: 'gasoline',
    location: 'Yên Bái', floodDate: '2024-09-09', floodDepthCm: 80,
    severity: 'high',
    damage: { engine: 'Đã đại tu', interior: 'Thay toàn bộ', electrical: 'Thay full', rust: 'Khung gầm có dấu hiệu nhẹ' },
    repairs: ['Đại tu động cơ', 'Thay full nội thất', 'Thay hệ thống điện', 'Sơn lại khung gầm'],
    inspectionScore: 62,
    description: 'Xe ngập sâu 80cm, đã đại tu hoàn chỉnh tại xưởng chính hãng. Báo cáo VIN đầy đủ.',
    minPrice: 380_000_000n, listPrice: 425_000_000n, originalPrice: 920_000_000n,
    status: ListingStatus.ACTIVE, warranty: '3 tháng',
  },
  {
    id: 'XN-2026-0003', sellerPhone: '84900000011',
    brand: 'Honda', model: 'City RS', year: 2022, vin: 'MRHGM6650NP345678',
    mileage: 18500, transmission: 'CVT', fuel: 'gasoline',
    location: 'TP. HCM', floodDate: '2024-09-10', floodDepthCm: 30,
    severity: 'low',
    damage: { engine: 'Không', interior: 'Thảm sàn ướt nhẹ', electrical: 'Không', rust: 'Không' },
    repairs: ['Thay thảm sàn', 'Vệ sinh nội thất'],
    inspectionScore: 91,
    description: 'Xe ngập nhẹ 30cm, không ảnh hưởng cấu trúc. Còn rất mới.',
    minPrice: 320_000_000n, listPrice: 358_000_000n, originalPrice: 624_000_000n,
    status: ListingStatus.ACTIVE, warranty: '12 tháng động cơ + hộp số',
  },
  {
    id: 'XN-2026-0004', sellerPhone: '84900000012',
    brand: 'Hyundai', model: 'Accent 1.4 AT', year: 2021, vin: 'KMHC351DBNU456789',
    mileage: 41000, transmission: 'AT', fuel: 'gasoline',
    location: 'Thái Nguyên', floodDate: '2024-09-09', floodDepthCm: 60,
    severity: 'medium',
    damage: { engine: 'Vệ sinh', interior: 'Thay sàn + ghế bọc', electrical: 'Thay hộp cầu chì', rust: 'Không' },
    repairs: ['Vệ sinh động cơ', 'Bọc lại ghế', 'Thay sàn xe'],
    inspectionScore: 74,
    description: 'Ngập 60cm, đã sửa nội thất + điện. Máy nguyên zin chưa bổ.',
    minPrice: 215_000_000n, listPrice: 245_000_000n, originalPrice: 450_000_000n,
    status: ListingStatus.ACTIVE, warranty: '6 tháng',
  },
  {
    id: 'XN-2026-0005', sellerPhone: '84900000013',
    brand: 'Kia', model: 'Seltos Premium', year: 2023, vin: 'KNAJ4815MPM567890',
    mileage: 12800, transmission: 'AT', fuel: 'gasoline',
    location: 'Hải Phòng', floodDate: '2024-09-09', floodDepthCm: 35,
    severity: 'low',
    damage: { engine: 'Không', interior: 'Thảm ướt', electrical: 'Không', rust: 'Không' },
    repairs: ['Vệ sinh sàn', 'Thay thảm', 'Khử mùi'],
    inspectionScore: 88,
    description: 'Xe gần như mới, ngập rất nhẹ trong gara, đã xử lý sạch.',
    minPrice: 425_000_000n, listPrice: 485_000_000n, originalPrice: 779_000_000n,
    status: ListingStatus.ACTIVE, warranty: '12 tháng',
  },
  {
    id: 'XN-2026-0006', sellerPhone: '84900000013',
    brand: 'Ford', model: 'Ranger XLS 2.2', year: 2020, vin: '6FPPXXMJ2PMA678901',
    mileage: 78000, transmission: 'AT', fuel: 'diesel',
    location: 'Lào Cai', floodDate: '2024-09-09', floodDepthCm: 95,
    severity: 'high',
    damage: { engine: 'Đại tu', interior: 'Thay nội thất', electrical: 'Thay full ECU + dây', rust: 'Khung sàn' },
    repairs: ['Đại tu máy diesel', 'Thay full nội thất', 'Sơn lại khung sàn', 'Thay turbo'],
    inspectionScore: 60,
    description: 'Bán tải ngập 95cm — đại tu hoàn chỉnh, thích hợp công trình.',
    minPrice: 350_000_000n, listPrice: 395_000_000n, originalPrice: 720_000_000n,
    status: ListingStatus.ACTIVE, warranty: '3 tháng',
  },
  {
    id: 'XN-2026-0007', sellerPhone: '84900000014',
    brand: 'VinFast', model: 'Lux A2.0', year: 2021, vin: 'RLUFG46G1MM789012',
    mileage: 45000, transmission: 'AT', fuel: 'gasoline',
    location: 'Quảng Ninh', floodDate: '2024-09-08', floodDepthCm: 55,
    severity: 'medium',
    damage: { engine: 'Vệ sinh + thay dầu', interior: 'Thay sàn + bọc ghế', electrical: 'Vệ sinh ECU', rust: 'Không' },
    repairs: ['Thay dầu nhớt', 'Bọc lại ghế da', 'Khử mùi nội thất'],
    inspectionScore: 76,
    description: 'Sedan size lớn nội địa, ngập 55cm, sửa chữa toàn diện.',
    minPrice: 380_000_000n, listPrice: 425_000_000n, originalPrice: 920_000_000n,
    status: ListingStatus.ACTIVE, warranty: '6 tháng',
  },
  {
    id: 'XN-2026-0008', sellerPhone: '84900000015',
    brand: 'Mitsubishi', model: 'Xpander 1.5 AT', year: 2022, vin: 'MMBJTKF60NF890123',
    mileage: 28000, transmission: 'AT', fuel: 'gasoline',
    location: 'Bắc Ninh', floodDate: '2024-09-09', floodDepthCm: 40,
    severity: 'medium',
    damage: { engine: 'Vệ sinh', interior: 'Thay thảm + thảm chân', electrical: 'Không', rust: 'Không' },
    repairs: ['Vệ sinh khoang máy', 'Thay thảm chân', 'Khử mùi'],
    inspectionScore: 82,
    description: '7 chỗ gia đình, ngập 40cm, máy ổn, nội thất đã làm mới.',
    minPrice: 320_000_000n, listPrice: 348_000_000n, originalPrice: 598_000_000n,
    status: ListingStatus.ACTIVE, warranty: '6 tháng',
  },
  {
    id: 'XN-2026-0009', sellerPhone: '84900000016',
    brand: 'Toyota', model: 'Camry 2.5Q', year: 2019, vin: 'JTNBE40K203901234',
    mileage: 65000, transmission: 'AT', fuel: 'gasoline',
    location: 'Đà Nẵng', floodDate: '2024-09-10', floodDepthCm: 50,
    severity: 'medium',
    damage: { engine: 'Vệ sinh kỹ', interior: 'Thay sàn + ghế da', electrical: 'Thay ECU', rust: 'Không' },
    repairs: ['Thay ECU', 'Bọc ghế da Nappa', 'Vệ sinh điều hòa'],
    inspectionScore: 80,
    description: 'Camry full option, ngập 50cm, đã đại tu nhẹ + nội thất mới.',
    minPrice: 580_000_000n, listPrice: 645_000_000n, originalPrice: 1_280_000_000n,
    status: ListingStatus.ACTIVE, warranty: '12 tháng',
  },
  {
    id: 'XN-2026-0010', sellerPhone: '84900000017',
    brand: 'Mazda', model: '3 1.5 Premium', year: 2019, vin: 'JM1BL1U73C1012345',
    mileage: 50000, transmission: 'AT', fuel: 'gasoline',
    location: 'Cần Thơ', floodDate: '2024-09-11', floodDepthCm: 25,
    severity: 'low',
    damage: { engine: 'Không', interior: 'Hơi ẩm', electrical: 'Không', rust: 'Không' },
    repairs: ['Vệ sinh nội thất', 'Khử mùi'],
    inspectionScore: 86,
    description: 'Mazda 3 ngập rất nhẹ, gần như không ảnh hưởng. Còn rất zin.',
    minPrice: 240_000_000n, listPrice: 264_000_000n, originalPrice: 469_000_000n,
    status: ListingStatus.ACTIVE, warranty: '6 tháng',
  },
  // 1 listing đang chờ duyệt
  {
    id: 'XN-2026-0011', sellerPhone: '84900000011',
    brand: 'Suzuki', model: 'XL7', year: 2021, vin: 'MM6S0UPXXR1123456',
    mileage: 32000, transmission: 'AT', fuel: 'gasoline',
    location: 'Bình Dương', floodDate: '2024-09-08', floodDepthCm: 60,
    severity: 'medium',
    damage: { engine: 'Vệ sinh', interior: 'Thay thảm', electrical: 'Vệ sinh ECU', rust: 'Không' },
    repairs: ['Thay thảm + sàn'],
    inspectionScore: 0,
    description: 'Đang chờ kiểm định.',
    minPrice: 380_000_000n, listPrice: 425_000_000n, originalPrice: 595_000_000n,
    status: ListingStatus.DRAFT_SUBMITTED,
  },
  // 1 listing đã ẩn
  {
    id: 'XN-2026-0012', sellerPhone: '84900000010',
    brand: 'Toyota', model: 'Innova', year: 2018, vin: 'MR2BF2BB100C234567',
    mileage: 95000, transmission: 'MT', fuel: 'gasoline',
    location: 'Hà Nội', floodDate: '2024-09-08', floodDepthCm: 70,
    severity: 'high',
    damage: { engine: 'Đại tu', interior: 'Thay full', electrical: 'Thay', rust: 'Có' },
    repairs: ['Đại tu', 'Thay nội thất'],
    inspectionScore: 55,
    description: 'Đã ẩn theo yêu cầu seller.',
    minPrice: 280_000_000n, listPrice: 320_000_000n, originalPrice: 550_000_000n,
    status: ListingStatus.HIDDEN,
  },
];

interface OfferSeed {
  listingId: string;
  buyerPhone: string;
  amount: bigint;
  message?: string;
  status?: OfferStatus;
}

const OFFERS: OfferSeed[] = [
  { listingId: 'XN-2026-0001', buyerPhone: '84900000020', amount: 270_000_000n, message: 'Em có thiện chí mua, cọc luôn nếu xe đúng mô tả.' },
  { listingId: 'XN-2026-0001', buyerPhone: '84900000021', amount: 282_000_000n, message: 'Tôi mua trong tuần này.' },
  { listingId: 'XN-2026-0001', buyerPhone: '84900000022', amount: 275_000_000n },
  { listingId: 'XN-2026-0002', buyerPhone: '84900000023', amount: 405_000_000n, message: 'Cần xe gấp, sẵn cọc 1%.' },
  { listingId: 'XN-2026-0002', buyerPhone: '84900000024', amount: 395_000_000n },
  { listingId: 'XN-2026-0003', buyerPhone: '84900000020', amount: 350_000_000n },
  { listingId: 'XN-2026-0003', buyerPhone: '84900000025', amount: 355_000_000n, message: 'Xe đẹp, chốt giá.', status: OfferStatus.ACCEPTED },
  { listingId: 'XN-2026-0004', buyerPhone: '84900000026', amount: 230_000_000n },
  { listingId: 'XN-2026-0004', buyerPhone: '84900000027', amount: 240_000_000n },
  { listingId: 'XN-2026-0005', buyerPhone: '84900000028', amount: 470_000_000n, message: 'Có thể trả tiền mặt 100%.' },
  { listingId: 'XN-2026-0006', buyerPhone: '84900000029', amount: 380_000_000n },
  { listingId: 'XN-2026-0007', buyerPhone: '84900000020', amount: 410_000_000n },
  { listingId: 'XN-2026-0008', buyerPhone: '84900000021', amount: 340_000_000n, message: 'Xe gia đình.' },
  { listingId: 'XN-2026-0009', buyerPhone: '84900000023', amount: 620_000_000n, message: 'Có rejected từ admin do chưa đủ KYC.', status: OfferStatus.REJECTED },
  { listingId: 'XN-2026-0010', buyerPhone: '84900000024', amount: 258_000_000n },
];

const BLOG_POSTS = [
  {
    slug: 'kiem-tra-xe-ngap-7-buoc',
    title: '7 bước kiểm tra xe ngập nước trước khi mua',
    excerpt: 'Quy trình 7 bước của kỹ sư xengap.vn giúp bạn không mua nhầm xe ngập nặng.',
    content: '## Mở đầu\n\nXe ngập nước là phân khúc đặc thù — giá rẻ nhưng nhiều rủi ro nếu không biết kiểm tra.\n\n## 7 bước\n\n1. Kiểm tra VIN với báo cáo lịch sử\n2. Xem dấu vết nước trong khoang máy\n3. Test ECU và hệ thống điện\n4. Kiểm tra nội thất + thảm sàn\n5. Lái thử trên đường xấu\n6. Đo độ ẩm khung gầm\n7. Xem báo cáo đại tu (nếu có)\n\nLiên hệ kỹ sư xengap.vn để được hỗ trợ kiểm định.',
    category: 'Hướng dẫn mua', readTime: 9, featured: true,
  },
  {
    slug: 'thi-truong-xe-ngap-2024',
    title: 'Thị trường xe ngập 2024: 1.247 giao dịch qua xengap.vn',
    excerpt: 'Phân tích 9 tháng đầu năm — giá trung bình giảm 42% so với xe nguyên bản.',
    content: '## Tổng quan\n\nNăm 2024 ghi nhận hơn 1.247 giao dịch xe ngập qua sàn xengap.vn, GMV ~520 tỷ đồng.\n\n## Phân khúc nóng\n\n- Sedan hạng B (Vios, City, Accent): chiếm 38%\n- SUV cỡ nhỏ (CX-5, Seltos): 27%\n- 7 chỗ MPV (Xpander, Innova): 18%\n\n## Khu vực\n\nMiền Bắc dẫn đầu (62%), TP.HCM (24%), miền Trung (14%).',
    category: 'Phân tích thị trường', readTime: 12, featured: true,
  },
  {
    slug: 'bao-hanh-xe-ngap-co-y-nghia-gi',
    title: 'Bảo hành xe ngập có ý nghĩa gì? So sánh các gói bảo hành',
    excerpt: 'Bảo hành 3 tháng / 6 tháng / 12 tháng khác nhau ở đâu — và bạn nên chọn gói nào.',
    content: '## Vấn đề lớn nhất sau khi mua xe ngập\n\nHệ thống điện và ECU thường lỗi sau 1-3 tháng sử dụng.\n\n## So sánh các gói\n\n| Gói | Phạm vi | Giá |\n|---|---|---|\n| 3 tháng | Động cơ + hộp số | Free |\n| 6 tháng | + Hệ thống điện | 2% giá xe |\n| 12 tháng | Toàn bộ trừ tiêu hao | 4% giá xe |',
    category: 'Bảo hành', readTime: 6, featured: false,
  },
  {
    slug: 'cach-tinh-gia-xe-ngap',
    title: 'Cách tính giá xe ngập — công thức của xengap.vn',
    excerpt: 'Markup 10% (ngập nhẹ) → 18% (ngập nặng). Seller nhận đúng minPrice nếu chốt deal.',
    content: '## Công thức\n\n```\nlistPrice = ceil(minPrice × markup) / 1000 × 1000\n```\n\nMarkup theo độ ngập:\n- low (<50cm): 1.10\n- medium (50-70cm): 1.14\n- high (>70cm): 1.18\n\n## Ví dụ\n\nMinPrice 250tr, severity medium → listPrice = 250 × 1.14 = 285tr.',
    category: 'Hướng dẫn bán', readTime: 4, featured: false,
  },
  {
    slug: 'rui-ro-mua-xe-ngap-tu-cho-den',
    title: '5 rủi ro khi mua xe ngập từ chợ đen — và cách xengap.vn loại trừ',
    excerpt: 'Tua đồng hồ km, sửa cosmetic, không có lịch sử — chợ đen đầy rẫy.',
    content: '## Top 5 rủi ro\n\n1. Tua đồng hồ km\n2. Sửa nội thất "cosmetic" che dấu vết ngập sâu\n3. Khung gầm chưa xử lý chống gỉ\n4. ECU đã can thiệp\n5. Không có hợp đồng + bảo hành\n\nxengap.vn yêu cầu kiểm định 7 bước trước khi đăng + escrow 1% bảo lãnh.',
    category: 'An toàn giao dịch', readTime: 7, featured: false,
  },
];

async function main() {
  console.log('seed:start');

  // === STEP 1: Users ===
  const superAdmin = await upsertUser({
    phone: '84900000001', fullName: 'Super Admin', password: SUPER_PWD, role: Role.SUPER_ADMIN,
    email: 'super@xengap.vn',
  });
  const admin = await upsertUser({
    phone: '84900000002', fullName: 'Admin Phương', password: ADMIN_PWD, role: Role.ADMIN,
    email: 'admin@xengap.vn',
  });
  const adminTwo = await upsertUser({
    phone: '84900000004', fullName: 'Admin Tuấn', password: ADMIN_PWD, role: Role.ADMIN,
    email: 'admin2@xengap.vn',
  });

  const inspectorHN = await upsertUser({
    phone: '84900000003', fullName: 'KS. Trần Minh Đức', password: INSPECTOR_PWD, role: Role.INSPECTOR,
    email: 'inspector.hn@xengap.vn',
  });
  const inspectorHCM = await upsertUser({
    phone: '84900000005', fullName: 'KS. Nguyễn Văn Hải', password: INSPECTOR_PWD, role: Role.INSPECTOR,
    email: 'inspector.hcm@xengap.vn',
  });
  const inspectorDN = await upsertUser({
    phone: '84900000006', fullName: 'KS. Lê Thị Mai', password: INSPECTOR_PWD, role: Role.INSPECTOR,
    email: 'inspector.dn@xengap.vn',
  });

  const sellers = await Promise.all([
    upsertUser({ phone: '84900000010', fullName: 'Anh Tuấn (HN)', password: USER_PWD, role: Role.SELLER }),
    upsertUser({ phone: '84900000011', fullName: 'Chị Hương (HCM)', password: USER_PWD, role: Role.SELLER }),
    upsertUser({ phone: '84900000012', fullName: 'Anh Quân', password: USER_PWD, role: Role.SELLER }),
    upsertUser({ phone: '84900000013', fullName: 'Chị Linh', password: USER_PWD, role: Role.SELLER }),
    upsertUser({ phone: '84900000014', fullName: 'Trần Quốc Bảo', password: USER_PWD, role: Role.SELLER }),
    upsertUser({ phone: '84900000015', fullName: 'Chị Ngọc', password: USER_PWD, role: Role.SELLER }),
    upsertUser({ phone: '84900000016', fullName: 'Anh Phúc (ĐN)', password: USER_PWD, role: Role.SELLER }),
    upsertUser({ phone: '84900000017', fullName: 'Chị Trang', password: USER_PWD, role: Role.SELLER }),
  ]);

  const buyers = await Promise.all([
    upsertUser({ phone: '84900000020', fullName: 'Nguyễn Văn An', password: USER_PWD, role: Role.BUYER }),
    upsertUser({ phone: '84900000021', fullName: 'Trần Thị Bình', password: USER_PWD, role: Role.BUYER }),
    upsertUser({ phone: '84900000022', fullName: 'Lê Hoàng Cường', password: USER_PWD, role: Role.BUYER }),
    upsertUser({ phone: '84900000023', fullName: 'Phạm Quốc Đạt', password: USER_PWD, role: Role.BUYER }),
    upsertUser({ phone: '84900000024', fullName: 'Vũ Minh Hằng', password: USER_PWD, role: Role.BUYER }),
    upsertUser({ phone: '84900000025', fullName: 'Đỗ Thanh Sơn', password: USER_PWD, role: Role.BUYER }),
    upsertUser({ phone: '84900000026', fullName: 'Bùi Thu Hà', password: USER_PWD, role: Role.BUYER, kyc: KycStatus.PENDING }),
    upsertUser({ phone: '84900000027', fullName: 'Hoàng Anh Tú', password: USER_PWD, role: Role.BUYER }),
    upsertUser({ phone: '84900000028', fullName: 'Đặng Thị Mỹ', password: USER_PWD, role: Role.BUYER }),
    upsertUser({ phone: '84900000029', fullName: 'Lý Quang Vinh', password: USER_PWD, role: Role.BUYER, kyc: KycStatus.NONE }),
    upsertUser({ phone: '84900000030', fullName: 'Trịnh Văn Khánh', password: USER_PWD, role: Role.BUYER }),
    upsertUser({ phone: '84900000031', fullName: 'Phan Thị Yến', password: USER_PWD, role: Role.BUYER, status: UserStatus.BLOCKED, kyc: KycStatus.REJECTED }),
  ]);

  const userByPhone = new Map<string, bigint>();
  [superAdmin, admin, adminTwo, inspectorHN, inspectorHCM, inspectorDN, ...sellers, ...buyers].forEach((u) => {
    userByPhone.set(u.phone, u.id);
  });

  console.log('seed:users', { total: userByPhone.size });

  // === STEP 2: Wipe transient tables (keep order to respect FKs) ===
  await prisma.$transaction([
    prisma.notification.deleteMany({}),
    prisma.outbox.deleteMany({}),
    prisma.ledgerEntry.deleteMany({}),
    prisma.dispute.deleteMany({}),
    prisma.transaction.deleteMany({}),
    prisma.deposit.deleteMany({}),
    prisma.offer.deleteMany({}),
    prisma.inspectionReport.deleteMany({}),
    prisma.inspectionRequest.deleteMany({}),
    prisma.kycRequest.deleteMany({}),
    prisma.blogPost.deleteMany({}),
    prisma.listingImage.deleteMany({}),
  ]);

  // === STEP 3: Listings ===
  for (const l of LISTINGS) {
    const sellerId = userByPhone.get(l.sellerPhone);
    if (!sellerId) throw new Error(`seller phone not found: ${l.sellerPhone}`);
    await prisma.listing.upsert({
      where: { id: l.id },
      update: {
        status: l.status,
        listPrice: l.listPrice,
        minPrice: l.minPrice,
        originalPrice: l.originalPrice,
        inspectionScore: l.inspectionScore || null,
      },
      create: {
        id: l.id,
        sellerId,
        brand: l.brand, model: l.model, year: l.year, vin: l.vin,
        mileage: l.mileage, transmission: l.transmission, fuel: l.fuel,
        location: l.location,
        floodDate: new Date(l.floodDate),
        floodDepthCm: l.floodDepthCm,
        floodLocation: l.location,
        severity: l.severity,
        damage: l.damage,
        repairs: l.repairs,
        inspectionScore: l.inspectionScore || null,
        warranty: l.warranty,
        description: l.description,
        minPrice: l.minPrice,
        listPrice: l.listPrice,
        originalPrice: l.originalPrice,
        status: l.status,
        publishedAt: l.status === ListingStatus.ACTIVE ? new Date() : null,
      },
    });

    if (l.imageKeys?.length) {
      await prisma.listingImage.createMany({
        data: l.imageKeys.map((k, i) => ({ listingId: l.id, s3Key: k, position: i })),
        skipDuplicates: true,
      });
    }
  }
  console.log('seed:listings', LISTINGS.length);

  // === STEP 4: Inspection requests + reports ===
  // For each ACTIVE listing → DONE inspection. DRAFT_SUBMITTED → PENDING.
  for (const l of LISTINGS) {
    if (l.status === ListingStatus.HIDDEN) continue;
    const inspectorPool = [inspectorHN, inspectorHCM, inspectorDN];
    const inspector = inspectorPool[Math.floor(Math.random() * inspectorPool.length)]!;
    const isPending = l.status === ListingStatus.DRAFT_SUBMITTED;

    const req = await prisma.inspectionRequest.create({
      data: {
        listingId: l.id,
        inspectorId: isPending ? null : inspector.id,
        status: isPending ? InspectionRequestStatus.PENDING : InspectionRequestStatus.DONE,
        scheduledAt: isPending ? null : new Date(Date.now() - 5 * 86400_000),
      },
    });
    if (!isPending) {
      await prisma.inspectionReport.create({
        data: {
          requestId: req.id,
          inspectorId: inspector.id,
          score: l.inspectionScore,
          damage: l.damage,
          repairs: l.repairs,
          approved: l.inspectionScore >= 60,
          notes: `Đã kiểm định 7 bước. Điểm tổng ${l.inspectionScore}/100.`,
        },
      });
    }
  }
  console.log('seed:inspections done');

  // === STEP 5: Offers ===
  const offerRecords: { listingId: string; buyerId: bigint; offerId: bigint; amount: bigint }[] = [];
  for (const o of OFFERS) {
    const buyerId = userByPhone.get(o.buyerPhone);
    if (!buyerId) continue;
    const created = await prisma.offer.create({
      data: {
        listingId: o.listingId,
        buyerId,
        amount: o.amount,
        message: o.message,
        status: o.status ?? OfferStatus.PENDING,
        decidedAt: o.status && o.status !== OfferStatus.PENDING ? new Date() : null,
      },
    });
    offerRecords.push({ listingId: o.listingId, buyerId, offerId: created.id, amount: o.amount });

    // increment denormalized count
    if ((o.status ?? OfferStatus.PENDING) === OfferStatus.PENDING) {
      await prisma.listing.update({
        where: { id: o.listingId },
        data: { offerCount: { increment: 1 } },
      });
    }
  }
  console.log('seed:offers', offerRecords.length);

  // === STEP 6: Mark listings with offers → HAS_BUYERS (except those already CLOSING/SOLD/HIDDEN/DRAFT) ===
  await prisma.listing.updateMany({
    where: {
      offerCount: { gt: 0 },
      status: ListingStatus.ACTIVE,
    },
    data: { status: ListingStatus.HAS_BUYERS },
  });

  // === STEP 7: Deposits ===
  // Pick 3 listings with offers → 1 HELD, 1 APPLIED, 1 PENDING_PAYMENT.
  const dep1 = await prisma.deposit.create({
    data: {
      buyerId: userByPhone.get('84900000020')!,
      listingId: 'XN-2026-0001',
      offerId: offerRecords.find((o) => o.listingId === 'XN-2026-0001' && o.amount === 270_000_000n)?.offerId,
      amount: 2_850_000n,
      idempotencyKey: randomUUID(),
      txnRef: 'VNPAY_DEMO_0001',
      status: DepositStatus.HELD,
      heldAt: new Date(Date.now() - 2 * 86400_000),
      viewBy: new Date(Date.now() + 86400_000),
    },
  });
  const dep2 = await prisma.deposit.create({
    data: {
      buyerId: userByPhone.get('84900000025')!,
      listingId: 'XN-2026-0003',
      offerId: offerRecords.find((o) => o.listingId === 'XN-2026-0003' && o.amount === 355_000_000n)?.offerId,
      amount: 3_580_000n,
      idempotencyKey: randomUUID(),
      txnRef: 'VNPAY_DEMO_0002',
      status: DepositStatus.APPLIED,
      heldAt: new Date(Date.now() - 7 * 86400_000),
    },
  });
  await prisma.deposit.create({
    data: {
      buyerId: userByPhone.get('84900000026')!,
      listingId: 'XN-2026-0004',
      amount: 2_450_000n,
      idempotencyKey: randomUUID(),
      status: DepositStatus.PENDING_PAYMENT,
    },
  });
  await prisma.deposit.create({
    data: {
      buyerId: userByPhone.get('84900000027')!,
      listingId: 'XN-2026-0004',
      amount: 2_450_000n,
      idempotencyKey: randomUUID(),
      txnRef: 'VNPAY_DEMO_REFUND_0001',
      status: DepositStatus.REFUNDED,
      heldAt: new Date(Date.now() - 10 * 86400_000),
    },
  });
  console.log('seed:deposits 4');

  // === STEP 8: Transactions ===
  // Use the ACCEPTED offer (XN-2026-0003 → buyer 25) — payout flow.
  const acceptedOffer = offerRecords.find((o) => o.listingId === 'XN-2026-0003' && o.amount === 355_000_000n);
  if (acceptedOffer) {
    const finalPrice = 355_000_000n;
    const commission = (finalPrice * 4n) / 100n;
    const txn = await prisma.transaction.create({
      data: {
        listingId: 'XN-2026-0003',
        buyerId: acceptedOffer.buyerId,
        sellerId: userByPhone.get('84900000011')!,
        offerId: acceptedOffer.offerId,
        depositId: dep2.id,
        finalPrice,
        commission,
        status: TxnStatus.PAID_OUT,
        balanceTxnRef: 'VNPAY_DEMO_BAL_0001',
        paidOutAt: new Date(Date.now() - 1 * 86400_000),
      },
    });
    await prisma.listing.update({
      where: { id: 'XN-2026-0003' },
      data: { status: ListingStatus.SOLD, soldAt: new Date(Date.now() - 1 * 86400_000) },
    });
    console.log('seed:transactions PAID_OUT', txn.id.toString());
  }

  // Another transaction in BALANCE_HELD (no payout yet) — for /admin/escrow demo
  const buyerForBalance = userByPhone.get('84900000020')!;
  const acceptOffer2 = await prisma.offer.create({
    data: {
      listingId: 'XN-2026-0001',
      buyerId: buyerForBalance,
      amount: 280_000_000n,
      message: '(seed: BALANCE_HELD demo)',
      status: OfferStatus.ACCEPTED,
      decidedAt: new Date(),
    },
  });
  await prisma.deposit.update({
    where: { id: dep1.id },
    data: { offerId: acceptOffer2.id },
  });
  const txn2 = await prisma.transaction.create({
    data: {
      listingId: 'XN-2026-0002', // different listing to avoid unique constraint
      buyerId: buyerForBalance,
      sellerId: userByPhone.get('84900000010')!,
      offerId: acceptOffer2.id,
      depositId: null,
      finalPrice: 420_000_000n,
      commission: (420_000_000n * 4n) / 100n,
      status: TxnStatus.BALANCE_HELD,
      balanceTxnRef: 'VNPAY_DEMO_BAL_0002',
    },
  });
  console.log('seed:transactions BALANCE_HELD', txn2.id.toString());

  // === STEP 9: Dispute (1 OPEN) ===
  await prisma.dispute.create({
    data: {
      transactionId: txn2.id,
      openerId: buyerForBalance,
      reason: 'Xe nhận về phát hiện ECU không đồng bộ với báo cáo kiểm định.',
      evidence: ['inspection/202410/01EVID.jpg', 'inspection/202410/01EVID2.jpg'],
      status: DisputeStatus.OPEN,
    },
  });

  // === STEP 10: KYC requests (1 PENDING) ===
  await prisma.kycRequest.create({
    data: {
      userId: userByPhone.get('84900000026')!, // Bùi Thu Hà — đã set kyc=PENDING ở user
      frontKey: 'kyc/202610/01CCCDFRONT.jpg',
      backKey: 'kyc/202610/01CCCDBACK.jpg',
      selfieKey: 'kyc/202610/01SELFIE.jpg',
    },
  });
  console.log('seed:kyc 1 pending');

  // === STEP 11: Notifications ===
  // Generate ~50 notifications spread across users
  const notifSeeds: { userId: bigint; type: string; title: string; body?: string }[] = [];
  // Buyer offer notifications
  for (const o of offerRecords.slice(0, 10)) {
    notifSeeds.push({
      userId: o.buyerId,
      type: 'offer.created',
      title: 'Đề xuất giá đã gửi',
      body: `Listing ${o.listingId} — đề xuất ${(Number(o.amount) / 1_000_000).toFixed(0)}tr.`,
    });
  }
  // Seller new offer notifications (masked)
  for (const o of offerRecords.slice(0, 8)) {
    const listing = LISTINGS.find((l) => l.id === o.listingId);
    if (!listing) continue;
    const sellerId = userByPhone.get(listing.sellerPhone);
    if (!sellerId) continue;
    notifSeeds.push({
      userId: sellerId,
      type: 'offer.received',
      title: 'Bạn có đề xuất giá mới',
      body: `Tin ${o.listingId} có người đề xuất.`,
    });
  }
  // Admin notifications
  notifSeeds.push({ userId: admin.id, type: 'kyc.pending', title: 'KYC chờ duyệt', body: '1 yêu cầu KYC mới.' });
  notifSeeds.push({ userId: admin.id, type: 'dispute.opened', title: 'Có tranh chấp mới', body: 'Buyer mở dispute trên transaction.' });
  notifSeeds.push({ userId: admin.id, type: 'listing.pending_review', title: 'Listing chờ duyệt', body: 'XN-2026-0011 cần kiểm định.' });
  // Inspector notifications
  notifSeeds.push({ userId: inspectorHN.id, type: 'inspection.assigned', title: 'Bạn được phân công kiểm định', body: 'Listing mới chờ kiểm định khu vực Hà Nội.' });
  notifSeeds.push({ userId: inspectorHCM.id, type: 'inspection.assigned', title: 'Bạn được phân công kiểm định', body: 'Listing mới chờ kiểm định khu vực HCM.' });

  await prisma.notification.createMany({
    data: notifSeeds.map((n) => ({
      userId: n.userId,
      type: n.type,
      title: n.title,
      body: n.body,
      data: {},
    })),
  });
  console.log('seed:notifications', notifSeeds.length);

  // === STEP 12: Blog posts ===
  await prisma.blogPost.createMany({
    data: BLOG_POSTS.map((p) => ({
      slug: p.slug,
      title: p.title,
      excerpt: p.excerpt,
      content: p.content,
      category: p.category,
      authorId: admin.id,
      featured: p.featured,
      readTime: p.readTime,
      publishedAt: new Date(Date.now() - Math.floor(Math.random() * 30) * 86400_000),
    })),
    skipDuplicates: true,
  });
  console.log('seed:blog', BLOG_POSTS.length);

  // === STEP 13: Audit log sample ===
  await prisma.auditLog.createMany({
    data: [
      {
        actorId: admin.id,
        action: 'listing.approve',
        targetType: 'listing',
        targetId: 'XN-2026-0001',
        before: { status: 'DRAFT_SUBMITTED' },
        after: { status: 'ACTIVE' },
        ip: '127.0.0.1',
      },
      {
        actorId: admin.id,
        action: 'offer.accept',
        targetType: 'offer',
        targetId: acceptedOffer?.offerId.toString() ?? '0',
        before: { status: 'PENDING' },
        after: { status: 'ACCEPTED' },
        ip: '127.0.0.1',
      },
    ],
  });

  console.log('seed:done', {
    users: userByPhone.size,
    listings: LISTINGS.length,
    offers: offerRecords.length + 1, // +1 for the BALANCE_HELD demo offer
    deposits: 4,
    transactions: 2,
    disputes: 1,
    kycPending: 1,
    notifications: notifSeeds.length,
    blogPosts: BLOG_POSTS.length,
  });
}

main()
  .catch((err) => {
    console.error('seed:error', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
