const express = require('express');
const puppeteer = require('puppeteer');
const cheerio = require('cheerio');
const NodeCache = require('node-cache');
const rateLimit = require('express-rate-limit');

const app = express();
const cors = require('cors');
app.use(cors());
const cache = new NodeCache({ stdTTL: 86400 }); // Cache 24 ore

app.use(express.json());

// Rate limiting: max 100 richieste per IP ogni 15 minuti
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100,
  message: 'Troppe richieste, riprova tra 15 minuti'
});
app.use('/api/', limiter);

// User agents per sembrare browser normali
const USER_AGENTS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
];

// Selettori CSS per i prezzi sui siti più comuni
const PRICE_SELECTORS = {
  'amazon.it': [
    '.a-price-whole',
    '.a-offscreen',
    '#price_inside_buybox',
    '.a-price .a-offscreen'
  ],
  'amazon.com': [
    '.a-price-whole',
    '.a-offscreen',
    '#price_inside_buybox'
  ],
  'zalando.it': [
    '[data-testid="price"]',
    '.sDq_FX',
    '.price'
  ],
  'mediaworld.it': [
    '.price-current',
    '.price-value',
    '.price'
  ],
  'unieuro.it': [
    '.price-current',
    '.price'
  ],
  'euronics.it': [
    '.price',
    '.current-price'
  ],
  'ebay.it': [
    '.u-flL.condText',
    '.x-price-primary',
    '#price .notranslate'
  ]
};

// Funzione per ottenere un User-Agent casuale
const getRandomUserAgent = () => {
  return USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];
};

// Funzione per determinare il dominio del sito
const getDomain = (url) => {
  try {
    const domain = new URL(url).hostname.toLowerCase();
    return domain.replace('www.', '');
  } catch {
    return null;
  }
};

// Estrazione con Cheerio (veloce, per HTML statico)
const extractPriceWithCheerio = async (url) => {
  try {
    const domain = getDomain(url);
    const selectors = PRICE_SELECTORS[domain] || ['.price', '[class*="price"]', '[id*="price"]'];
    
    const response = await fetch(url, {
      headers: {
        'User-Agent': getRandomUserAgent(),
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'it-IT,it;q=0.8,en-US;q=0.5,en;q=0.3',
        'Accept-Encoding': 'gzip, deflate',
        'Connection': 'keep-alive',
        'Upgrade-Insecure-Requests': '1',
      }
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const html = await response.text();
    const $ = cheerio.load(html);
    
    // Prova tutti i selettori per questo dominio
    for (const selector of selectors) {
      const priceElement = $(selector).first();
      if (priceElement.length > 0) {
        let priceText = priceElement.text().trim();
        
        // Pulizia del testo del prezzo
        const price = extractNumberFromPrice(priceText);
        if (price && price > 0) {
          return {
            price: price,
            currency: 'EUR',
            source: domain,
            method: 'cheerio',
            originalText: priceText
          };
        }
      }
    }
    
    return null;
  } catch (error) {
    console.error('Errore Cheerio:', error.message);
    return null;
  }
};

// Estrazione con Puppeteer (più lenta, per contenuto dinamico)
const extractPriceWithPuppeteer = async (url) => {
  let browser = null;
  try {
    browser = await puppeteer.launch({
      headless: 'new',
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-accelerated-2d-canvas',
        '--no-first-run',
        '--no-zygote',
        '--single-process',
        '--disable-gpu'
      ]
    });

    const page = await browser.newPage();
    await page.setUserAgent(getRandomUserAgent());
    
    // Blocca immagini e CSS per velocità
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      if (req.resourceType() === 'stylesheet' || req.resourceType() === 'image') {
        req.abort();
      } else {
        req.continue();
      }
    });

    await page.goto(url, { waitUntil: 'networkidle0', timeout: 15000 });
    
    const domain = getDomain(url);
    const selectors = PRICE_SELECTORS[domain] || ['.price', '[class*="price"]', '[id*="price"]'];
    
    // Prova tutti i selettori
    for (const selector of selectors) {
      try {
        await page.waitForSelector(selector, { timeout: 3000 });
        const priceText = await page.$eval(selector, el => el.textContent.trim());
        
        const price = extractNumberFromPrice(priceText);
        if (price && price > 0) {
          return {
            price: price,
            currency: 'EUR',
            source: domain,
            method: 'puppeteer',
            originalText: priceText
          };
        }
      } catch {
        // Selettore non trovato, prova il prossimo
        continue;
      }
    }
    
    return null;
  } catch (error) {
    console.error('Errore Puppeteer:', error.message);
    return null;
  } finally {
    if (browser) {
      await browser.close();
    }
  }
};

// Funzione per estrarre numero dal testo del prezzo
const extractNumberFromPrice = (text) => {
  if (!text) return null;
  
  // Rimuovi tutto eccetto numeri, virgole e punti
  let cleaned = text.replace(/[^\d,.\s]/g, '');
  
  // Pattern comuni per prezzi italiani
  const patterns = [
    /(\d{1,3}(?:\.\d{3})*),(\d{2})/,  // 1.234,56
    /(\d+),(\d{2})/,                   // 123,45
    /(\d+)\.(\d{2})/,                  // 123.45 (formato US)
    /(\d+)/                            // 123 (senza decimali)
  ];
  
  for (const pattern of patterns) {
    const match = cleaned.match(pattern);
    if (match) {
      if (pattern.source.includes(',')) {
        // Formato italiano: sostituisci punti e usa virgola come decimale
        const euros = match[1].replace(/\./g, '');
        const cents = match[2] || '00';
        return parseFloat(`${euros}.${cents}`);
      } else if (pattern.source.includes('\\.')) {
        // Formato US con punto decimale
        return parseFloat(match[0]);
      } else {
        // Solo numero intero
        return parseInt(match[1]);
      }
    }
  }
  
  return null;
};

// Endpoint principale per estrarre prezzo
app.post('/api/extract-price', async (req, res) => {
  try {
    const { url } = req.body;
    
    if (!url) {
      return res.status(400).json({ error: 'URL richiesto' });
    }
    
    // Verifica cache
    const cacheKey = `price_${url}`;
    const cached = cache.get(cacheKey);
    if (cached) {
      return res.json({
        ...cached,
        cached: true,
        timestamp: new Date().toISOString()
      });
    }
    
    console.log(`Estrazione prezzo per: ${url}`);
    
    // Prova prima con Cheerio (più veloce)
    let result = await extractPriceWithCheerio(url);
    
    // Se fallisce, prova con Puppeteer
    if (!result) {
      console.log('Cheerio fallito, provo con Puppeteer...');
      result = await extractPriceWithPuppeteer(url);
    }
    
    if (result) {
      // Salva in cache
      cache.set(cacheKey, result);
      
      res.json({
        ...result,
        cached: false,
        timestamp: new Date().toISOString()
      });
    } else {
      res.status(404).json({
        error: 'Prezzo non trovato',
        message: 'Impossibile estrarre il prezzo da questo URL',
        url: url
      });
    }
    
  } catch (error) {
    console.error('Errore generale:', error);
    res.status(500).json({
      error: 'Errore interno del server',
      message: error.message
    });
  }
});

// Endpoint per verificare se un sito è supportato
app.get('/api/supported-sites', (req, res) => {
  const supportedSites = Object.keys(PRICE_SELECTORS);
  res.json({
    sites: supportedSites,
    count: supportedSites.length,
    note: 'Il sistema prova comunque su tutti i siti, questi sono solo ottimizzati'
  });
});

// Health check
app.get('/api/health', (req, res) => {
  res.json({
    status: 'OK',
    timestamp: new Date().toISOString(),
    cache_keys: cache.keys().length
  });
});

// Endpoint per testare estrazione
app.post('/api/test-extraction', async (req, res) => {
  const { url } = req.body;
  
  try {
    const cheerioResult = await extractPriceWithCheerio(url);
    const puppeteerResult = await extractPriceWithPuppeteer(url);
    
    res.json({
      url,
      cheerio: cheerioResult,
      puppeteer: puppeteerResult,
      recommendation: cheerioResult ? 'cheerio' : puppeteerResult ? 'puppeteer' : 'failed'
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => {
  console.log(`🚀 Server di estrazione prezzi avviato sulla porta ${PORT}`);
  console.log(`📊 Cache TTL: 24 ore`);
  console.log(`🛡️ Rate limit: 100 richieste / 15 minuti per IP`);
});

module.exports = app;