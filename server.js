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
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36'
];

// Selettori CSS per i prezzi sui siti più comuni - AGGIORNATI 2024
const PRICE_SELECTORS = {
  'amazon.it': [
    '.a-price-whole',
    '.a-offscreen',
    '#price_inside_buybox',
    '.a-price .a-offscreen',
    '[data-a-price-amount]',
    '.a-price-range .a-offscreen',
    '#apex_desktop .a-offscreen',
    '[data-testid="price-value"]',
    '.a-price-symbol + .a-price-whole',
    '#corePrice_feature_div .a-offscreen',
    '.a-price-fraction',
    '#priceblock_dealprice',
    '#priceblock_ourprice'
  ],
  'amazon.com': [
    '.a-price-whole',
    '.a-offscreen',
    '#price_inside_buybox',
    '[data-a-price-amount]'
  ],
  'zalando.it': [
    '[data-testid="price"]',
    '.sDq_FX',
    '.price',
    '[data-testid="price-current"]'
  ],
  'mediaworld.it': [
    '.price-current',
    '.price-value',
    '.price',
    '[data-testid="price"]',
    '.product-price'
  ],
  'unieuro.it': [
    '.price-current',
    '.price',
    '.product-price',
    '[data-testid="price"]'
  ],
  'euronics.it': [
    '.price',
    '.current-price',
    '.product-price'
  ],
  'ebay.it': [
    '.u-flL.condText',
    '.x-price-primary',
    '#price .notranslate',
    '[data-testid="price"]'
  ],
  'eprice.it': [
    '.price',
    '.current-price',
    '.product-price',
    '[data-testid="price"]'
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

// 🆕 ESTRAZIONE MIGLIORATA con Cheerio (veloce, per HTML statico)
const extractPriceWithCheerio = async (url) => {
  try {
    const domain = getDomain(url);
    const selectors = PRICE_SELECTORS[domain] || ['.price', '[class*="price"]', '[id*="price"]'];
    
    console.log(`🔍 Tentativo Cheerio per ${domain}`);
    
    // 🆕 HEADERS MIGLIORATI per bypassare le protezioni
    const headers = {
      'User-Agent': getRandomUserAgent(),
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7',
      'Accept-Language': 'it-IT,it;q=0.9,en-US;q=0.8,en;q=0.7',
      'Accept-Encoding': 'gzip, deflate, br, zstd',
      'Connection': 'keep-alive',
      'Upgrade-Insecure-Requests': '1',
      'Sec-Fetch-Dest': 'document',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-Site': 'none',
      'Sec-Fetch-User': '?1',
      'Cache-Control': 'max-age=0',
      'sec-ch-ua': '"Google Chrome";v="120", "Chromium";v="120", "Not_A Brand";v="99"',
      'sec-ch-ua-mobile': '?0',
      'sec-ch-ua-platform': '"Windows"'
    };

    // 🆕 AGGIUNGI REFERER per Amazon
    if (domain.includes('amazon')) {
      headers['Referer'] = 'https://www.google.com/';
      console.log(`🎯 Usando referer Google per Amazon`);
    }

    const response = await fetch(url, {
      headers: headers,
      redirect: 'follow'
    });

    console.log(`📋 Response status: ${response.status} per ${domain}`);

    if (!response.ok) {
      console.log(`❌ HTTP Error ${response.status} per ${domain}`);
      throw new Error(`HTTP ${response.status}`);
    }

    const html = await response.text();
    console.log(`📄 HTML ricevuto: ${html.length} caratteri da ${domain}`);
    
    const $ = cheerio.load(html);
    
    // 🆕 SELETTORI SPECIFICI per Amazon
    if (domain.includes('amazon')) {
      console.log(`🎯 Usando selettori Amazon specifici per ${domain}`);
      
      const amazonSelectors = PRICE_SELECTORS[domain];
      for (const selector of amazonSelectors) {
        const priceElement = $(selector).first();
        if (priceElement.length > 0) {
          let priceText = priceElement.text().trim();
          console.log(`💰 Amazon - Trovato con selettore ${selector}: "${priceText}"`);
          
          const price = extractNumberFromPrice(priceText);
          if (price && price > 0) {
            console.log(`✅ Amazon - Prezzo estratto: €${price}`);
            return {
              price: price,
              currency: 'EUR',
              source: domain,
              method: 'cheerio',
              originalText: priceText,
              selector: selector
            };
          }
        }
      }
    }
    
    // Prova tutti i selettori per questo dominio (fallback)
    console.log(`🔄 Tentativo con selettori generici per ${domain}`);
    for (const selector of selectors) {
      const priceElement = $(selector).first();
      if (priceElement.length > 0) {
        let priceText = priceElement.text().trim();
        console.log(`💰 Generico - Trovato con selettore ${selector}: "${priceText}"`);
        
        const price = extractNumberFromPrice(priceText);
        if (price && price > 0) {
          console.log(`✅ Generico - Prezzo estratto: €${price} da ${domain}`);
          return {
            price: price,
            currency: 'EUR',
            source: domain,
            method: 'cheerio',
            originalText: priceText,
            selector: selector
          };
        }
      }
    }
    
    console.log(`❌ Nessun prezzo trovato con Cheerio per ${domain}`);
    return null;
    
  } catch (error) {
    console.error(`❌ Errore Cheerio per ${url}:`, error.message);
    return null;
  }
};

// 🆕 ESTRAZIONE MIGLIORATA con Puppeteer (più lenta, per contenuto dinamico)
const extractPriceWithPuppeteer = async (url) => {
  let browser = null;
  try {
    const domain = getDomain(url);
    console.log(`🤖 Tentativo Puppeteer per ${domain}`);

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
        '--disable-gpu',
        // 🆕 Argomenti aggiuntivi per bypassare bot detection
        '--disable-blink-features=AutomationControlled',
        '--disable-features=VizDisplayCompositor',
        '--disable-web-security',
        '--disable-features=TranslateUI',
        '--disable-extensions',
        '--disable-plugins'
      ]
    });

    const page = await browser.newPage();
    
    // 🆕 NASCONDE CHE È PUPPETEER
    await page.evaluateOnNewDocument(() => {
      Object.defineProperty(navigator, 'webdriver', {
        get: () => undefined,
      });
      
      // Remove the default puppeteer user agent
      delete navigator.__proto__.webdriver;
      
      // Mock languages and plugins
      Object.defineProperty(navigator, 'languages', {
        get: () => ['it-IT', 'it', 'en-US', 'en'],
      });
      
      Object.defineProperty(navigator, 'plugins', {
        get: () => [1, 2, 3, 4, 5],
      });
    });

    await page.setUserAgent(getRandomUserAgent());
    
    // 🆕 HEADERS EXTRA per Puppeteer
    await page.setExtraHTTPHeaders({
      'Accept-Language': 'it-IT,it;q=0.9,en-US;q=0.8,en;q=0.7',
      'Accept-Encoding': 'gzip, deflate, br',
      'Cache-Control': 'max-age=0',
      'sec-ch-ua': '"Google Chrome";v="120", "Chromium";v="120", "Not_A Brand";v="99"',
      'sec-ch-ua-mobile': '?0',
      'sec-ch-ua-platform': '"Windows"'
    });
    
    // Blocca immagini e CSS per velocità 
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      if (req.resourceType() === 'stylesheet' || req.resourceType() === 'image') {
        req.abort();
      } else {
        req.continue();
      }
    });

    console.log(`🚀 Puppeteer navigando verso ${url}`);
    await page.goto(url, { waitUntil: 'networkidle0', timeout: 20000 });
    
    // 🆕 ASPETTA UN PO' per il contenuto dinamico
    await page.waitForTimeout(2000);
    
    const selectors = PRICE_SELECTORS[domain] || ['.price', '[class*="price"]', '[id*="price"]'];
    
    // Prova tutti i selettori
    for (const selector of selectors) {
      try {
        console.log(`🎯 Puppeteer tentativo selettore: ${selector}`);
        await page.waitForSelector(selector, { timeout: 5000 });
        const priceText = await page.$eval(selector, el => el.textContent.trim());
        console.log(`💰 Puppeteer trovato: "${priceText}" con ${selector}`);
        
        const price = extractNumberFromPrice(priceText);
        if (price && price > 0) {
          console.log(`✅ Puppeteer successo: €${price} da ${domain}`);
          return {
            price: price,
            currency: 'EUR',
            source: domain,
            method: 'puppeteer',
            originalText: priceText,
            selector: selector
          };
        }
      } catch (selectorError) {
        console.log(`⏭️ Selettore ${selector} non trovato, continuo...`);
        continue;
      }
    }
    
    console.log(`❌ Nessun prezzo trovato con Puppeteer per ${domain}`);
    return null;
    
  } catch (error) {
    console.error(`❌ Errore Puppeteer per ${url}:`, error.message);
    return null;
  } finally {
    if (browser) {
      await browser.close();
    }
  }
};

// Funzione per estrarre numero dal testo del prezzo - MIGLIORATA
const extractNumberFromPrice = (text) => {
  if (!text) return null;
  
  console.log(`🔢 Parsing prezzo: "${text}"`);
  
  // Rimuovi tutto eccetto numeri, virgole e punti
  let cleaned = text.replace(/[^\d,.\s]/g, '');
  cleaned = cleaned.trim();
  
  console.log(`🧹 Testo pulito: "${cleaned}"`);
  
  // Pattern comuni per prezzi italiani ed europei
  const patterns = [
    /(\d{1,3}(?:\.\d{3})*),(\d{2})/,  // 1.234,56 (formato IT)
    /(\d+),(\d{2})/,                   // 123,45 (formato IT)
    /(\d+)\.(\d{2})$/,                 // 123.45 (formato US finale)
    /(\d{1,3}(?:,\d{3})*).(\d{2})/,   // 1,234.56 (formato US)
    /(\d+)/                            // 123 (solo numero intero)
  ];
  
  for (const pattern of patterns) {
    const match = cleaned.match(pattern);
    if (match) {
      console.log(`🎯 Pattern match: ${pattern.source} -> ${match[0]}`);
      
      if (pattern.source.includes(',') && pattern.source.includes('(\\\\.\\\\d{3})')) {
        // Formato italiano con migliaia: 1.234,56
        const euros = match[1].replace(/\./g, '');
        const cents = match[2] || '00';
        const result = parseFloat(`${euros}.${cents}`);
        console.log(`💰 Prezzo formato IT: €${result}`);
        return result;
      } else if (pattern.source.includes(',') && !pattern.source.includes('\\\\.')) {
        // Formato italiano semplice: 123,45
        const euros = match[1];
        const cents = match[2] || '00';
        const result = parseFloat(`${euros}.${cents}`);
        console.log(`💰 Prezzo formato IT semplice: €${result}`);
        return result;
      } else if (pattern.source.includes('\\\\.') && pattern.source.includes('$')) {
        // Formato US con punto decimale finale
        const result = parseFloat(match[0]);
        console.log(`💰 Prezzo formato US: €${result}`);
        return result;
      } else if (pattern.source === '(\\\\d+)') {
        // Solo numero intero
        const result = parseInt(match[1]);
        console.log(`💰 Prezzo intero: €${result}`);
        return result;
      }
    }
  }
  
  console.log(`❌ Nessun pattern match per: "${text}"`);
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
      console.log(`💾 Cache hit per: ${url}`);
      return res.json({
        ...cached,
        cached: true,
        timestamp: new Date().toISOString()
      });
    }
    
    console.log(`🚀 === INIZIO ESTRAZIONE PER: ${url} ===`);
    
    // Prova prima con Cheerio (più veloce)
    let result = await extractPriceWithCheerio(url);
    
    // Se fallisce, prova con Puppeteer
    if (!result) {
      console.log('❌ Cheerio fallito, provo con Puppeteer...');
      result = await extractPriceWithPuppeteer(url);
    }
    
    if (result) {
      console.log(`🎉 SUCCESSO! Prezzo trovato: €${result.price} con metodo ${result.method}`);
      
      // Salva in cache
      cache.set(cacheKey, result);
      
      res.json({
        ...result,
        cached: false,
        timestamp: new Date().toISOString()
      });
    } else {
      console.log(`❌ FALLIMENTO TOTALE per: ${url}`);
      
      res.status(404).json({
        error: 'Prezzo non trovato',
        message: 'Impossibile estrarre il prezzo da questo URL',
        url: url,
        suggestion: 'Prova con un URL di Amazon o un altro e-commerce supportato'
      });
    }
    
  } catch (error) {
    console.error('❌ Errore generale:', error);
    res.status(500).json({
      error: 'Errore interno del server',
      message: error.message,
      stack: process.env.NODE_ENV === 'development' ? error.stack : undefined
    });
  }
});

// Endpoint per verificare se un sito è supportato
app.get('/api/supported-sites', (req, res) => {
  const supportedSites = Object.keys(PRICE_SELECTORS);
  res.json({
    sites: supportedSites,
    count: supportedSites.length,
    note: 'Il sistema prova comunque su tutti i siti, questi sono solo ottimizzati',
    last_updated: '2025-01-24'
  });
});

// Health check
app.get('/api/health', (req, res) => {
  res.json({
    status: 'OK',
    timestamp: new Date().toISOString(),
    cache_keys: cache.keys().length,
    version: '2.0.0',
    improvements: 'Enhanced headers, anti-bot detection, better selectors'
  });
});

// 🆕 ENDPOINT per testare estrazione con debug completo
app.post('/api/test-extraction', async (req, res) => {
  const { url } = req.body;
  
  if (!url) {
    return res.status(400).json({ error: 'URL richiesto' });
  }
  
  console.log(`🧪 TEST MODE per: ${url}`);
  
  try {
    const startTime = Date.now();
    
    console.log(`⏱️ Avvio test Cheerio...`);
    const cheerioStart = Date.now();
    const cheerioResult = await extractPriceWithCheerio(url);
    const cheerioTime = Date.now() - cheerioStart;
    
    console.log(`⏱️ Avvio test Puppeteer...`);
    const puppeteerStart = Date.now();
    const puppeteerResult = await extractPriceWithPuppeteer(url);
    const puppeteerTime = Date.now() - puppeteerStart;
    
    const totalTime = Date.now() - startTime;
    
    res.json({
      url,
      domain: getDomain(url),
      results: {
        cheerio: {
          result: cheerioResult,
          time_ms: cheerioTime,
          success: !!cheerioResult
        },
        puppeteer: {
          result: puppeteerResult,
          time_ms: puppeteerTime,
          success: !!puppeteerResult
        }
      },
      recommendation: cheerioResult ? 'cheerio' : puppeteerResult ? 'puppeteer' : 'failed',
      total_time_ms: totalTime,
      test_timestamp: new Date().toISOString()
    });
  } catch (error) {
    res.status(500).json({ 
      error: error.message,
      url: url,
      test_timestamp: new Date().toISOString()
    });
  }
});

// 🆕 ENDPOINT per clear cache (utile per testing)
app.post('/api/clear-cache', (req, res) => {
  const keys = cache.keys();
  cache.flushAll();
  res.json({
    message: 'Cache svuotata',
    cleared_keys: keys.length,
    timestamp: new Date().toISOString()
  });
});

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => {
  console.log(`🚀 Server di estrazione prezzi v2.0 avviato sulla porta ${PORT}`);
  console.log(`💾 Cache TTL: 24 ore`);
  console.log(`🛡️ Rate limit: 100 richieste / 15 minuti per IP`);
  console.log(`🔧 Miglioramenti: Headers avanzati, anti-bot detection, selettori 2024`);
  console.log(`📊 Siti supportati: ${Object.keys(PRICE_SELECTORS).length}`);
});

module.exports = app;
