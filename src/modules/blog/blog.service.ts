import { Prisma } from '@prisma/client';
import slugify from 'slugify';
import { prisma } from '../../config/prisma.js';
import { AppError } from '../../lib/app-error.js';
import { renderMarkdown, readTimeMinutes } from '../../lib/markdown.js';
import { assertObjectExistsAndValid } from '../../lib/storage/s3.js';
import type { AuthUser } from '../../http/middlewares/auth.js';
import type {
  BlogQueryInput,
  CreatePostInput,
  UpdatePostInput,
} from './blog.dto.js';

const BLOG_COVER_MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
};

function mimeFromKey(key: string): string {
  const ext = key.split('.').pop()?.toLowerCase() ?? '';
  const mime = BLOG_COVER_MIME[ext];
  if (!mime) throw AppError.badRequest('invalid_cover_mime');
  return mime;
}

function makeSlug(title: string): string {
  const s = slugify(title, { lower: true, strict: true, trim: true });
  return s.slice(0, 120) || `post-${Date.now()}`;
}

type CardRow = {
  id: bigint;
  slug: string;
  title: string;
  excerpt: string | null;
  category: string | null;
  featured: boolean;
  coverKey: string | null;
  readTime: number | null;
  publishedAt: Date | null;
  createdAt: Date;
};

function toCard(p: CardRow) {
  return {
    id: p.id.toString(),
    slug: p.slug,
    title: p.title,
    excerpt: p.excerpt,
    category: p.category,
    featured: p.featured,
    coverKey: p.coverKey,
    readTime: p.readTime,
    publishedAt: p.publishedAt,
    createdAt: p.createdAt,
  };
}

type FullRow = CardRow & {
  content: string;
  authorId: bigint | null;
  updatedAt: Date;
};

function toDetail(p: FullRow) {
  return {
    id: p.id.toString(),
    slug: p.slug,
    title: p.title,
    excerpt: p.excerpt,
    category: p.category,
    featured: p.featured,
    coverKey: p.coverKey,
    readTime: p.readTime,
    publishedAt: p.publishedAt,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    authorId: p.authorId ? p.authorId.toString() : null,
    content: p.content,
    contentHtml: renderMarkdown(p.content),
  };
}

// ---------- Public ----------

export async function listPublic(input: BlogQueryInput) {
  const where: Prisma.BlogPostWhereInput = {
    publishedAt: { not: null },
  };
  if (input.category) where.category = input.category;
  if (input.featured !== undefined) where.featured = input.featured;
  if (input.q) {
    where.OR = [
      { title: { contains: input.q, mode: 'insensitive' } },
      { excerpt: { contains: input.q, mode: 'insensitive' } },
    ];
  }

  const rows = await prisma.blogPost.findMany({
    where,
    orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
    take: input.limit + 1,
    ...(input.cursor ? { cursor: { id: BigInt(input.cursor) }, skip: 1 } : {}),
    select: {
      id: true,
      slug: true,
      title: true,
      excerpt: true,
      category: true,
      featured: true,
      coverKey: true,
      readTime: true,
      publishedAt: true,
      createdAt: true,
    },
  });

  const hasMore = rows.length > input.limit;
  const slice = hasMore ? rows.slice(0, input.limit) : rows;
  const last = slice[slice.length - 1];
  const nextCursor = hasMore && last ? last.id.toString() : null;

  return { items: slice.map(toCard), nextCursor };
}

export async function getPublicBySlug(slug: string) {
  const post = await prisma.blogPost.findUnique({
    where: { slug },
    select: {
      id: true,
      slug: true,
      title: true,
      excerpt: true,
      category: true,
      featured: true,
      coverKey: true,
      readTime: true,
      publishedAt: true,
      createdAt: true,
      updatedAt: true,
      authorId: true,
      content: true,
    },
  });
  if (!post || !post.publishedAt) throw AppError.notFound('post_not_found');
  return toDetail(post);
}

// ---------- Admin ----------

export async function create(actor: AuthUser, input: CreatePostInput) {
  if (input.coverKey) {
    await assertObjectExistsAndValid(input.coverKey, mimeFromKey(input.coverKey));
  }

  const slug = input.slug ?? makeSlug(input.title);
  const readTime = readTimeMinutes(input.content);
  const publishedAt = input.published ? new Date() : null;

  try {
    const post = await prisma.blogPost.create({
      data: {
        slug,
        title: input.title,
        excerpt: input.excerpt ?? null,
        content: input.content,
        category: input.category ?? null,
        coverKey: input.coverKey ?? null,
        featured: input.featured,
        readTime,
        authorId: actor.id,
        publishedAt,
      },
      select: {
        id: true,
        slug: true,
        title: true,
        excerpt: true,
        category: true,
        featured: true,
        coverKey: true,
        readTime: true,
        publishedAt: true,
        createdAt: true,
        updatedAt: true,
        authorId: true,
        content: true,
      },
    });
    return toDetail(post);
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw AppError.conflict('slug_taken', 'A post with this slug already exists');
    }
    throw err;
  }
}

export async function update(_actor: AuthUser, id: bigint, input: UpdatePostInput) {
  const existing = await prisma.blogPost.findUnique({
    where: { id },
    select: { id: true, content: true, publishedAt: true },
  });
  if (!existing) throw AppError.notFound('post_not_found');

  if (input.coverKey) {
    await assertObjectExistsAndValid(input.coverKey, mimeFromKey(input.coverKey));
  }

  const data: Prisma.BlogPostUpdateInput = {};
  if (input.title !== undefined) data.title = input.title;
  if (input.excerpt !== undefined) data.excerpt = input.excerpt;
  if (input.category !== undefined) data.category = input.category;
  if (input.coverKey !== undefined) data.coverKey = input.coverKey;
  if (input.featured !== undefined) data.featured = input.featured;
  if (input.content !== undefined) {
    data.content = input.content;
    data.readTime = readTimeMinutes(input.content);
  }
  if (input.published !== undefined) {
    if (input.published && !existing.publishedAt) {
      data.publishedAt = new Date();
    } else if (!input.published) {
      data.publishedAt = null;
    }
  }

  const post = await prisma.blogPost.update({
    where: { id },
    data,
    select: {
      id: true,
      slug: true,
      title: true,
      excerpt: true,
      category: true,
      featured: true,
      coverKey: true,
      readTime: true,
      publishedAt: true,
      createdAt: true,
      updatedAt: true,
      authorId: true,
      content: true,
    },
  });
  return toDetail(post);
}

export async function remove(_actor: AuthUser, id: bigint): Promise<{ id: string }> {
  try {
    await prisma.blogPost.delete({ where: { id } });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2025') {
      throw AppError.notFound('post_not_found');
    }
    throw err;
  }
  return { id: id.toString() };
}
