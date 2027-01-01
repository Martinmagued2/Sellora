import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Cross-Origin-Resource-Policy': 'cross-origin',
};

function jsonCors(body, init = {}) {
  return NextResponse.json(body, {
    ...init,
    headers: { ...CORS_HEADERS, ...(init.headers || {}) },
  });
}

let _admin = null;
function getAdmin() {
  if (!_admin) {
    _admin = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.SUPABASE_SERVICE_ROLE_KEY
    );
  }
  return _admin;
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

function formatPrice(amount, currency) {
  const num = Number(amount);
  if (!Number.isFinite(num)) return `0 ${currency}`;
  return `${num.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })} ${currency}`;
}

export async function POST(req) {
  try {
    const body = await req.json().catch(() => ({}));
    const { prompt = '', storeId, accountId } = body;
    const targetId = storeId || accountId;

    if (!targetId) {
      return jsonCors({ success: false, error: 'storeId or accountId is required' }, { status: 400 });
    }

    const db = getAdmin();

    // Resolve storeId -> account_id (supports stores.id, stores.slug, or accounts.id)
    let resolvedAccountId = null;
    let resolvedStoreId = null;

    const { data: storeById } = await db
      .from('stores')
      .select('id, account_id')
      .eq('id', targetId)
      .maybeSingle();

    if (storeById) {
      resolvedAccountId = storeById.account_id;
      resolvedStoreId = storeById.id;
    } else {
      const { data: storeBySlug } = await db
        .from('stores')
        .select('id, account_id')
        .eq('slug', targetId)
        .maybeSingle();
      if (storeBySlug) {
        resolvedAccountId = storeBySlug.account_id;
        resolvedStoreId = storeBySlug.id;
      } else {
        const { data: accountRow } = await db
          .from('accounts')
          .select('id')
          .eq('id', targetId)
          .maybeSingle();
        if (accountRow) {
          resolvedAccountId = accountRow.id;
        }
      }
    }

    if (!resolvedAccountId) {
      return jsonCors({ success: false, error: 'Store not found' }, { status: 404 });
    }

    const { data: account } = await db
      .from('accounts')
      .select('currency, business_name')
      .eq('id', resolvedAccountId)
      .maybeSingle();
    const currency = account?.currency || 'EGP';

    const query = String(prompt || '').trim().toLowerCase();

    // Query real products strictly scoped to this store / account
    let prodQuery = db
      .from('products')
      .select('id, name, price, stock, category, description, image_urls')
      .eq('account_id', resolvedAccountId)
      .gt('stock', 0);

    if (resolvedStoreId) {
      prodQuery = prodQuery.eq('store_id', resolvedStoreId);
    }

    const { data: allProducts } = await prodQuery.order('created_at', { ascending: false }).limit(30);
    const catalog = allProducts || [];

    // Filter by keywords in prompt if any match; otherwise return top available products
    const tokens = query.split(/\s+/).filter((w) => w.length >= 3);
    const matched = tokens.length > 0
      ? catalog.filter((p) => {
          const hay = `${p.name || ''} ${p.category || ''} ${p.description || ''}`.toLowerCase();
          return tokens.some((t) => hay.includes(t));
        })
      : [];
    const selected = (matched.length > 0 ? matched : catalog).slice(0, 3);

    const bundleItems = selected.map((p) => ({
      id: p.id,
      title: p.name,
      rawPrice: Number(p.price) || 0,
      price: formatPrice(p.price, currency),
      category: p.category || null,
      inStock: Number(p.stock) > 0,
      image: Array.isArray(p.image_urls) && p.image_urls.length > 0 ? p.image_urls[0] : null,
    }));

    const numericTotal = bundleItems.reduce((sum, item) => sum + item.rawPrice, 0);
    let responseType = 'recommendation';
    let replyText =
      bundleItems.length > 0
        ? `Here ${bundleItems.length === 1 ? 'is a matching item' : `are ${bundleItems.length} items`} currently in stock from ${account?.business_name || 'this store'}:`
        : `There are currently no in-stock products matching your request at ${account?.business_name || 'this store'}.`;

    let comparison = null;
    if ((query.includes('compare') || query.includes('versus') || query.includes('vs')) && bundleItems.length >= 2) {
      responseType = 'comparison';
      replyText = 'Here is a side-by-side comparison of available items from the catalog:';
      comparison = {
        itemA: {
          name: bundleItems[0].title,
          price: bundleItems[0].price,
          category: bundleItems[0].category || 'Catalog item',
          inStock: bundleItems[0].inStock,
        },
        itemB: {
          name: bundleItems[1].title,
          price: bundleItems[1].price,
          category: bundleItems[1].category || 'Catalog item',
          inStock: bundleItems[1].inStock,
        },
      };
    }

    return jsonCors({
      success: true,
      replyText,
      responseType,
      currency,
      bundleItems,
      comparison,
      discountBadge: null,
      totalPrice: formatPrice(numericTotal, currency),
    });
  } catch (error) {
    console.error('[CO-SHOPPER] error:', error.message);
    return jsonCors({ success: false, error: 'Failed to load recommendations' }, { status: 500 });
  }
}

