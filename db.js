const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, 'lumiveda.db');
const dbDir = path.dirname(DB_PATH);
if (!fs.existsSync(dbDir)) {
  fs.mkdirSync(dbDir, { recursive: true });
}
const db = new DatabaseSync(DB_PATH);

db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA journal_mode = WAL;');

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, key] = storedHash.split(':');
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(key, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

function initSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      phone TEXT DEFAULT '',
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      category TEXT NOT NULL CHECK(category IN ('scented', 'decorative', 'hamper', 'gift')),
      scent_family TEXT NOT NULL,
      price INTEGER NOT NULL,
      original_price INTEGER,
      burn_time TEXT NOT NULL,
      weight TEXT NOT NULL,
      notes TEXT NOT NULL,
      short_desc TEXT NOT NULL,
      description TEXT NOT NULL,
      image TEXT NOT NULL,
      badge TEXT DEFAULT '',
      featured INTEGER NOT NULL DEFAULT 0,
      stock INTEGER NOT NULL DEFAULT 25
    );

    CREATE TABLE IF NOT EXISTS reviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      reviewer_name TEXT NOT NULL,
      rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 5),
      title TEXT NOT NULL,
      comment TEXT NOT NULL,
      verified_purchase INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS cart_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      quantity INTEGER NOT NULL DEFAULT 1,
      UNIQUE(user_id, product_id)
    );

    CREATE TABLE IF NOT EXISTS wishlist_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(user_id, product_id)
    );

    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_number TEXT NOT NULL UNIQUE,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      customer_name TEXT NOT NULL,
      customer_email TEXT NOT NULL,
      customer_phone TEXT NOT NULL,
      shipping_address TEXT NOT NULL,
      city TEXT NOT NULL,
      pincode TEXT NOT NULL,
      gift_note TEXT DEFAULT '',
      payment_method TEXT NOT NULL CHECK(payment_method IN ('UPI', 'COD')),
      upi_id TEXT DEFAULT '',
      upi_transaction_id TEXT DEFAULT '',
      payment_status TEXT NOT NULL,
      subtotal INTEGER NOT NULL,
      discount INTEGER NOT NULL DEFAULT 0,
      shipping_fee INTEGER NOT NULL DEFAULT 0,
      total INTEGER NOT NULL,
      status TEXT NOT NULL,
      courier_name TEXT DEFAULT 'Ekart Logistics',
      awb_number TEXT DEFAULT '',
      current_location TEXT DEFAULT 'Velvet Flames Fulfillment Hub',
      delivery_partner_name TEXT DEFAULT '',
      delivery_partner_phone TEXT DEFAULT '',
      status_history TEXT NOT NULL,
      estimated_delivery TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id),
      product_name TEXT NOT NULL,
      product_image TEXT NOT NULL,
      unit_price INTEGER NOT NULL,
      quantity INTEGER NOT NULL
    );
  `);

  const orderCols = db.prepare("PRAGMA table_info('orders')").all();
  if (!orderCols.some((c) => c.name === 'upi_transaction_id')) {
    db.exec("ALTER TABLE orders ADD COLUMN upi_transaction_id TEXT DEFAULT '';");
  }
  if (!orderCols.some((c) => c.name === 'courier_name')) {
    db.exec("ALTER TABLE orders ADD COLUMN courier_name TEXT DEFAULT 'Ekart Logistics';");
  }
  if (!orderCols.some((c) => c.name === 'awb_number')) {
    db.exec("ALTER TABLE orders ADD COLUMN awb_number TEXT DEFAULT '';");
  }
  if (!orderCols.some((c) => c.name === 'current_location')) {
    db.exec("ALTER TABLE orders ADD COLUMN current_location TEXT DEFAULT 'Velvet Flames Fulfillment Hub';");
  }
  if (!orderCols.some((c) => c.name === 'delivery_partner_name')) {
    db.exec("ALTER TABLE orders ADD COLUMN delivery_partner_name TEXT DEFAULT '';");
  }
  if (!orderCols.some((c) => c.name === 'delivery_partner_phone')) {
    db.exec("ALTER TABLE orders ADD COLUMN delivery_partner_phone TEXT DEFAULT '';");
  }
}

function seedDatabase() {
  const simpleDescriptions = {
    'amber-sandalwood-apothecary': 'Warm sandalwood and vanilla scented soy candle in an amber glass jar.',
    'meadow-lavender-chamomile': 'Calming lavender and chamomile soy candle in a ceramic jar.',
    'blood-orange-bergamot': 'Fresh blood orange and rosemary scented candle in frosted glass.',
    'sculptural-bubble-duo': 'Ivory and blush sculptural beeswax bubble candle set.',
    'artisan-twisted-tapers': 'Set of three hand-dipped twisted beeswax dinner candles.',
    'botanical-lotus-pillar': 'Carved lotus decorative pillar candle with soft floral scent.',
    'signature-atelier-hamper': 'Gift box with two ceramic candles, wick trimmer, and matches.',
    'festive-spice-glow-hamper': 'Festive gift hamper with three spiced amber votives and wax melts.',
    'serenity-spa-wellness-hamper': 'Spa hamper with eucalyptus candle, pillow mist, snuffer, and loofah.',
    'emerald-velvet-keepsake': 'Emerald fluted glass candle packed in a velvet-lined gift box.',
    'champagne-rosewood-trio': 'Set of three mini scented gift candles in an ivory presentation box.',
    'pressed-botanical-dome-gift': 'Pair of glass-dome soy gift candles decorated with pressed flowers.'
  };

  const existingCount = db.prepare('SELECT COUNT(*) AS count FROM products').get().count;
  if (existingCount > 0) {
    const syncDesc = db.prepare('UPDATE products SET short_desc = ?, description = ? WHERE slug = ?');
    for (const [slug, desc] of Object.entries(simpleDescriptions)) {
      syncDesc.run(desc, desc, slug);
    }
    db.prepare("UPDATE products SET name = 'Velvet Flames Signature Atelier Hamper' WHERE slug = 'signature-atelier-hamper'").run();
    db.prepare("DELETE FROM orders WHERE order_number = 'LUM-2026-1001'").run();
    return;
  }

  const products = [
    // SCENTED CANDLES
    {
      slug: 'amber-sandalwood-apothecary',
      name: 'Mysore Sandalwood & Vanilla',
      category: 'scented',
      scent_family: 'Woody & Warm',
      price: 899,
      original_price: 1099,
      burn_time: '50 hrs',
      weight: '240g Natural Soy Wax',
      notes: ['Mysore Sandalwood', 'Madagascar Vanilla', 'Warm Amber'],
      short_desc: 'Warm sandalwood and vanilla scented soy candle in an amber glass jar.',
      description: 'Warm sandalwood and vanilla scented soy candle in an amber glass jar.',
      image: '/images/scented-sandalwood.jpg',
      badge: 'Bestseller',
      featured: 1,
      stock: 32
    },
    {
      slug: 'meadow-lavender-chamomile',
      name: 'Kashmiri Lavender & Chamomile',
      category: 'scented',
      scent_family: 'Floral & Herbal',
      price: 799,
      original_price: 949,
      burn_time: '45 hrs',
      weight: '210g Botanical Soy',
      notes: ['Highland Lavender', 'Roman Chamomile', 'White Cedar'],
      short_desc: 'Calming lavender and chamomile soy candle in a ceramic jar.',
      description: 'Calming lavender and chamomile soy candle in a ceramic jar.',
      image: '/images/scented-lavender.jpg',
      badge: 'Bestseller',
      featured: 1,
      stock: 28
    },
    {
      slug: 'blood-orange-bergamot',
      name: 'Sicilian Blood Orange & Rosemary',
      category: 'scented',
      scent_family: 'Citrus & Fresh',
      price: 749,
      original_price: null,
      burn_time: '42 hrs',
      weight: '200g Soy & Coconut Blend',
      notes: ['Blood Orange Zest', 'Calabrian Bergamot', 'Garden Rosemary'],
      short_desc: 'Fresh blood orange and rosemary scented candle in frosted glass.',
      description: 'Fresh blood orange and rosemary scented candle in frosted glass.',
      image: '/images/scented-citrus.jpg',
      badge: 'New',
      featured: 0,
      stock: 24
    },

    // DECORATIVE CANDLES
    {
      slug: 'sculptural-bubble-duo',
      name: 'Ivory & Blush Bubble Sculptural Duo',
      category: 'decorative',
      scent_family: 'Unscented / Subtle',
      price: 699,
      original_price: 849,
      burn_time: '30 hrs (Set)',
      weight: '260g Pure Beeswax & Soy',
      notes: ['Pure Beeswax', 'Subtle Honey Hint', 'Hand-Molded'],
      short_desc: 'Ivory and blush sculptural beeswax bubble candle set.',
      description: 'Ivory and blush sculptural beeswax bubble candle set.',
      image: '/images/decorative-bubble.jpg',
      badge: 'Bestseller',
      featured: 1,
      stock: 40
    },
    {
      slug: 'artisan-twisted-tapers',
      name: 'Hand-Dipped Twisted Taper Trio',
      category: 'decorative',
      scent_family: 'Unscented / Subtle',
      price: 649,
      original_price: null,
      burn_time: '24 hrs (Set of 3)',
      weight: '270g Dripless Beeswax',
      notes: ['Terracotta', 'Sage Olive', 'Warm Ivory'],
      short_desc: 'Set of three hand-dipped twisted beeswax dinner candles.',
      description: 'Set of three hand-dipped twisted beeswax dinner candles.',
      image: '/images/decorative-twisted.jpg',
      badge: '',
      featured: 0,
      stock: 35
    },
    {
      slug: 'botanical-lotus-pillar',
      name: 'Botanical Lotus Relief Pillar',
      category: 'decorative',
      scent_family: 'Floral & Herbal',
      price: 849,
      original_price: 999,
      burn_time: '38 hrs',
      weight: '310g Botanical Wax',
      notes: ['Sacred Lotus', 'Wild Rosewater', 'Soft Musk'],
      short_desc: 'Carved lotus decorative pillar candle with soft floral scent.',
      description: 'Carved lotus decorative pillar candle with soft floral scent.',
      image: '/images/decorative-floral.jpg',
      badge: 'Limited',
      featured: 1,
      stock: 18
    },

    // HAMPER CANDLES
    {
      slug: 'signature-atelier-hamper',
      name: 'Velvet Flames Signature Atelier Hamper',
      category: 'hamper',
      scent_family: 'Woody & Warm',
      price: 2499,
      original_price: 2999,
      burn_time: '95 hrs Total',
      weight: '2 x 220g Candles + Brass Care Kit',
      notes: ['Sandalwood Amber', 'Lavender Mist', 'Brass Wick Trimmer'],
      short_desc: 'Gift box with two ceramic candles, wick trimmer, and matches.',
      description: 'Gift box with two ceramic candles, wick trimmer, and matches.',
      image: '/images/hamper-luxury.jpg',
      badge: 'Bestseller',
      featured: 1,
      stock: 15
    },
    {
      slug: 'festive-spice-glow-hamper',
      name: 'Festive Spice & Amber Votive Hamper',
      category: 'hamper',
      scent_family: 'Spiced & Gourmand',
      price: 1899,
      original_price: 2299,
      burn_time: '72 hrs Total',
      weight: '3 Votives + Botanical Wax Melts',
      notes: ['Ceylon Cinnamon', 'Star Anise', 'Roasted Tonka'],
      short_desc: 'Festive gift hamper with three spiced amber votives and wax melts.',
      description: 'Festive gift hamper with three spiced amber votives and wax melts.',
      image: '/images/hamper-festive.jpg',
      badge: 'Gift Favorite',
      featured: 1,
      stock: 20
    },
    {
      slug: 'serenity-spa-wellness-hamper',
      name: 'Serenity Spa & Ritual Hamper',
      category: 'hamper',
      scent_family: 'Floral & Herbal',
      price: 2199,
      original_price: 2599,
      burn_time: '55 hrs + Mist',
      weight: '240g Candle + Pillow Mist + Snuffer',
      notes: ['Silver Eucalyptus', 'Chamomile Mist', 'Ceramic Snuffer'],
      short_desc: 'Spa hamper with eucalyptus candle, pillow mist, snuffer, and loofah.',
      description: 'Spa hamper with eucalyptus candle, pillow mist, snuffer, and loofah.',
      image: '/images/hamper-wellness.jpg',
      badge: 'New',
      featured: 0,
      stock: 22
    },

    // GIFT CANDLES
    {
      slug: 'emerald-velvet-keepsake',
      name: 'Emerald Fluted Velvet Keepsake Gift',
      category: 'gift',
      scent_family: 'Spiced & Gourmand',
      price: 1399,
      original_price: 1649,
      burn_time: '55 hrs',
      weight: '280g Soy & Apricot Wax',
      notes: ['Smoked Oud', 'Spiced Fig', 'Velvet Rose'],
      short_desc: 'Emerald fluted glass candle packed in a velvet-lined gift box.',
      description: 'Emerald fluted glass candle packed in a velvet-lined gift box.',
      image: '/images/gift-velvet.jpg',
      badge: 'Gift Favorite',
      featured: 1,
      stock: 25
    },
    {
      slug: 'champagne-rosewood-trio',
      name: 'Champagne & Rosewood Gift Trio',
      category: 'gift',
      scent_family: 'Floral & Herbal',
      price: 1299,
      original_price: 1499,
      burn_time: '60 hrs (3 x 20 hrs)',
      weight: '3 x 100g Mini Glass Jars',
      notes: ['Pink Champagne', 'Indian Rosewood', 'White Peony'],
      short_desc: 'Set of three mini scented gift candles in an ivory presentation box.',
      description: 'Set of three mini scented gift candles in an ivory presentation box.',
      image: '/images/gift-celebration.jpg',
      badge: '',
      featured: 0,
      stock: 30
    },
    {
      slug: 'pressed-botanical-dome-gift',
      name: 'Pressed Botanical Wedding Favor Set',
      category: 'gift',
      scent_family: 'Citrus & Fresh',
      price: 1099,
      original_price: null,
      burn_time: '36 hrs (Pair)',
      weight: '2 x 140g Dome Soy Candles',
      notes: ['Neroli Blossom', 'White Tea', 'Pressed Baby’s Breath'],
      short_desc: 'Pair of glass-dome soy gift candles decorated with pressed flowers.',
      description: 'Pair of glass-dome soy gift candles decorated with pressed flowers.',
      image: '/images/gift-wedding.jpg',
      badge: 'Limited',
      featured: 0,
      stock: 22
    }
  ];

  const insertProduct = db.prepare(`
    INSERT INTO products (
      slug, name, category, scent_family, price, original_price,
      burn_time, weight, notes, short_desc, description, image, badge, featured, stock
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const productIds = [];
  for (const p of products) {
    const res = insertProduct.run(
      p.slug, p.name, p.category, p.scent_family, p.price, p.original_price,
      p.burn_time, p.weight, JSON.stringify(p.notes), p.short_desc, p.description,
      p.image, p.badge, p.featured, p.stock
    );
    productIds.push(Number(res.lastInsertRowid));
  }

  // Seed demo user
  const insertUser = db.prepare(`
    INSERT INTO users (name, email, phone, password_hash)
    VALUES (?, ?, ?, ?)
  `);
  const demoUserRes = insertUser.run(
    'Ananya Sharma',
    'ananya@lumiveda.in',
    '9876543210',
    hashPassword('Candle@123')
  );
  const demoUserId = Number(demoUserRes.lastInsertRowid);

  // Seed realistic customer reviews for all 12 products
  const seededReviews = [
    [0, 'Meera Nair', 5, 'Warmest evening scent ever', 'The sandalwood and vanilla balance is heavenly—strong throw without feeling artificial or cloying.', 1],
    [0, 'Rohan Verma', 5, 'Zero soot and long burn', 'Already burned half the jar over 3 weeks and the glass stays spotless. Packaging was super sturdy.', 1],
    [0, 'Kavya Iyer', 4, 'Cozy spa vibes', 'Love the wooden lid and soft amber glow in my living room.', 1],
    [1, 'Priya Menon', 5, 'Helps me unwind before sleep', 'Natural lavender—nothing chemical about it. The ceramic jar now holds my makeup brushes!', 1],
    [1, 'Siddharth Rao', 5, 'Gifted to my sister', 'She lights it every night while reading. Subtle chamomile note makes it extra soothing.', 1],
    [2, 'Tanya Kapoor', 5, 'Instant mood booster', 'Fresh blood orange and rosemary smells like a sunlit Mediterranean terrace.', 1],
    [2, 'Arjun Mehta', 4, 'Crisp daytime candle', 'Great for my home office desk. Clean burn and very refreshing.', 0],
    [3, 'Neha Kulkarni', 5, 'Looks like gallery art', 'Placed the ivory bubble cube and arch on my travertine tray and everyone asks where they are from.', 1],
    [3, 'Diya Sengupta', 5, 'Firm beeswax quality', 'Doesn’t sweat in warm weather and holds its sharp sculptural edges.', 1],
    [4, 'Aarav Joshi', 5, 'Elevated our dinner table', 'The terracotta and sage twisted tapers burned evenly for our anniversary dinner without dripping.', 1],
    [4, 'Sana Sheikh', 4, 'Gorgeous muted palette', 'Colors match earthy linen tableware beautifully.', 1],
    [5, 'Ritika Bansal', 5, 'Too pretty to burn—almost!', 'The embossed lotus petals glow like a lantern once lit. Worth every rupee.', 1],
    [5, 'Nikhil Desai', 5, 'Stunning centerpiece', 'Bought two for our living room console and the faint rosewater aroma is lovely.', 1],
    [6, 'Aditi Malhotra', 5, 'Best housewarming hamper', 'The brass wick trimmer + apothecary matches make this look ten times more expensive than it is.', 1],
    [6, 'Vikram Sethi', 5, 'Delivered gift-ready', 'Ordered via UPI and it arrived ribbon-wrapped with our handwritten message card.', 1],
    [7, 'Pooja Krishnan', 5, 'Diwali gifting hit', 'Cinnamon and star anise fills the whole foyer. Friends loved the festive votives.', 1],
    [7, 'Harsh Vardhan', 4, 'Rich spiced aroma', 'Great festive hamper; wax melts were a thoughtful bonus.', 1],
    [8, 'Shreya Bose', 5, 'True at-home spa', 'Eucalyptus candle + pillow mist is my Sunday evening ritual now.', 1],
    [8, 'Karan Malhotra', 5, 'Thoughtful wellness gift', 'My mom loved the ceramic snuffer and calm herbal scent.', 1],
    [9, 'Ishita Roy', 5, 'Velvet box feels regal', 'Emerald fluted glass reflects candlelight like jewels. Smoked oud & fig is intoxicating.', 1],
    [9, 'Devika Chauhan', 5, 'Luxurious keepsake', 'Perfect milestone birthday gift—zero extra wrapping needed.', 1],
    [10, 'Nandini Gupta', 5, 'Cute trio for gifting', 'All three scents are distinct and delicate. Love the ivory ribbon box.', 1],
    [10, 'Rhea D’Souza', 4, 'Great value gift set', 'Compact jars burn cleanly for 20+ hours each.', 1],
    [11, 'Zoya Khan', 5, 'Dreamy wedding favors', 'Ordered for bridesmaid boxes—pressed flowers and neroli scent felt bespoke.', 1],
    [11, 'Manav Arora', 5, 'Delicate and elegant', 'Glass domes make them look timeless on a vanity.', 1]
  ];

  const insertReview = db.prepare(`
    INSERT INTO reviews (product_id, user_id, reviewer_name, rating, title, comment, verified_purchase, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now', ?))
  `);

  seededReviews.forEach((rev, idx) => {
    const [pIdx, name, rating, title, comment, verified] = rev;
    insertReview.run(
      productIds[pIdx],
      idx === 0 ? demoUserId : null,
      name,
      rating,
      title,
      comment,
      verified,
      `-${(idx + 1) * 2} days`
    );
  });
}

initSchema();
seedDatabase();

module.exports = {
  db,
  hashPassword,
  verifyPassword
};
