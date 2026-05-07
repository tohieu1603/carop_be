import { z } from 'zod';

const vin = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-HJ-NPR-Z0-9]{11,17}$/, 'VIN không hợp lệ');

const severity = z.enum(['low', 'medium', 'high']);

const transmission = z.enum(['MT', 'AT', 'CVT', 'DCT']);
const fuel = z.enum(['gasoline', 'diesel', 'hybrid', 'electric']);

const yearMin = 1990;
const yearMax = new Date().getUTCFullYear() + 1;

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'flood_date phải dạng YYYY-MM-DD')
  .refine((s) => !Number.isNaN(Date.parse(s)), 'flood_date không hợp lệ');

// S3 keys returned by /api/upload/sign — `listing/YYYYMM/ULID.ext`.
const imageKey = z
  .string()
  .regex(
    /^listing\/\d{6}\/[0-9A-HJKMNP-TV-Z]{26}\.(jpg|png|webp)$/,
    'imageKey không hợp lệ',
  );

export const CreateListingDto = z
  .object({
    brand: z.string().trim().min(1).max(40),
    model: z.string().trim().min(1).max(40),
    year: z.number().int().min(yearMin).max(yearMax),
    vin,
    mileage: z.number().int().min(0).max(2_000_000),
    transmission,
    fuel,
    location: z.string().trim().min(2).max(80),
    floodDate: isoDate,
    floodDepthCm: z.number().int().min(0).max(200),
    floodLocation: z.string().trim().min(2).max(120),
    severity,
    damage: z.record(z.string(), z.unknown()).default({}),
    repairs: z.array(z.string().trim().min(1).max(120)).max(50).default([]),
    minPrice: z.number().int().min(20_000_000).max(100_000_000_000),
    originalPrice: z.number().int().min(20_000_000).max(100_000_000_000),
    description: z.string().trim().max(4000).optional(),
    warranty: z.string().trim().max(200).optional(),
    imageKeys: z.array(imageKey).min(4).max(20),
  })
  .strict();

export type CreateListingInput = z.infer<typeof CreateListingDto>;

// Update is a partial of a subset (no VIN/year/originalPrice mutation; severity must
// be re-priced if it changes — handled in service).
export const UpdateListingDto = z
  .object({
    brand: z.string().trim().min(1).max(40).optional(),
    model: z.string().trim().min(1).max(40).optional(),
    year: z.number().int().min(yearMin).max(yearMax).optional(),
    mileage: z.number().int().min(0).max(2_000_000).optional(),
    transmission: transmission.optional(),
    fuel: fuel.optional(),
    location: z.string().trim().min(2).max(80).optional(),
    floodDate: isoDate.optional(),
    floodDepthCm: z.number().int().min(0).max(200).optional(),
    floodLocation: z.string().trim().min(2).max(120).optional(),
    severity: severity.optional(),
    damage: z.record(z.string(), z.unknown()).optional(),
    repairs: z.array(z.string().trim().min(1).max(120)).max(50).optional(),
    minPrice: z.number().int().min(20_000_000).max(100_000_000_000).optional(),
    description: z.string().trim().max(4000).optional(),
    warranty: z.string().trim().max(200).optional(),
    imageKeys: z.array(imageKey).min(4).max(20).optional(),
    version: z.number().int().min(0),
  })
  .strict();

export type UpdateListingInput = z.infer<typeof UpdateListingDto>;

export const BrowseListingsQuery = z
  .object({
    q: z.string().trim().max(80).optional(),
    brand: z.string().trim().max(40).optional(),
    severity: severity.optional(),
    location: z.string().trim().max(80).optional(),
    priceMin: z.coerce.number().int().min(0).optional(),
    priceMax: z.coerce.number().int().min(0).optional(),
    yearMin: z.coerce.number().int().min(yearMin).max(yearMax).optional(),
    yearMax: z.coerce.number().int().min(yearMin).max(yearMax).optional(),
    sort: z.enum(['newest', 'priceAsc', 'priceDesc']).default('newest'),
    cursor: z.string().max(120).optional(),
    limit: z.coerce.number().int().min(1).max(24).default(20),
  })
  .strict();

export type BrowseListingsInput = z.infer<typeof BrowseListingsQuery>;

export const MarkSoldDto = z
  .object({
    finalPrice: z.number().int().min(1),
  })
  .strict();
