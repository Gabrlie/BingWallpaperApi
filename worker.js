// EdgeOne边缘函数 - Bing壁纸API与图片代理
addEventListener('fetch', event => {
  event.respondWith(handleRequest(event.request));
});

async function handleRequest(request) {
  const url = new URL(request.url);
  const pathname = url.pathname;
  
  // 根据路径判断请求类型
  if (pathname === '/' || pathname === '') {
    // 根目录访问 - 返回图片
    return handleImageRequest(request);
  } else if (pathname.startsWith('/api') || pathname.includes('api')) {
    // API访问 - 返回JSON数据
    return handleApiRequest(request);
  } else {
    // 其他路径 - 返回404
    return new Response('Not Found', { status: 404 });
  }
}

// 处理图片请求 - 直接返回图片
async function handleImageRequest(request) {
  // 处理预检请求
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 200,
      headers: getCorsHeaders(),
    });
  }

  try {
    const url = new URL(request.url);
    const params = url.searchParams;
    
    // 获取参数
    const idx = params.get('idx') || '0';
    const mkt = params.get('mkt') || 'zh-CN';
    const resolution = params.get('resolution') || '1920x1080';
    
    console.log(`图片请求 - idx: ${idx}, mkt: ${mkt}, resolution: ${resolution}`);
    
    // 首先获取图片信息
    const imageData = await getBingImageData(idx, mkt, 1);
    
    if (!imageData || !imageData.images || imageData.images.length === 0) {
      return createErrorResponse('无法获取Bing壁纸信息', 404);
    }
    
    const image = imageData.images[0];
    let imageUrl;
    
    // 根据分辨率参数选择对应的图片URL
    if (resolution === 'uhd' || resolution === '4k') {
      imageUrl = `https://www.bing.com${image.urlbase}_UHD.jpg`;
    } else if (resolution === 'mobile') {
      imageUrl = `https://www.bing.com${image.urlbase}_768x1366.jpg`;
    } else if (resolution === 'thumbnail') {
      imageUrl = `https://www.bing.com${image.urlbase}_400x240.jpg`;
    } else {
      // 默认或自定义分辨率
      imageUrl = `https://www.bing.com${image.urlbase}_${resolution}.jpg`;
    }
    
    console.log(`代理图片URL: ${imageUrl}`);
    
    // 代理图片请求 - 带重试机制
    const imageResponse = await fetchImageWithRetry(imageUrl);
    
    if (!imageResponse.ok) {
      console.error(`图片请求失败: ${imageResponse.status}`);
      return createErrorResponse(`图片加载失败: ${imageResponse.status}`, 502);
    }
    
    // 获取图片数据
    const imageBuffer = await imageResponse.arrayBuffer();
    const contentType = imageResponse.headers.get('content-type') || 'image/jpeg';
    
    // 构建响应头
    const headers = {
      ...getCorsHeaders(),
      'Content-Type': contentType,
      'Content-Length': imageBuffer.byteLength.toString(),
      'Cache-Control': 'public, max-age=86400, s-maxage=172800', // 缓存24小时，EdgeOne缓存48小时
      'Last-Modified': new Date().toUTCString(),
      'ETag': `"bing-${idx}-${resolution}-${Date.now()}"`,
      // 图片信息头
      'X-Image-Title': encodeURIComponent(image.title || ''),
      'X-Image-Copyright': encodeURIComponent(image.copyright || ''),
      'X-Image-Date': image.startdate || '',
      'X-Resolution': resolution,
      'X-Powered-By': 'EdgeOne-Image-Proxy',
    };
    
    console.log(`成功返回图片，大小: ${imageBuffer.byteLength} bytes`);
    
    return new Response(imageBuffer, {
      status: 200,
      headers: headers,
    });
    
  } catch (error) {
    console.error('图片请求处理错误:', error);
    return createErrorResponse(`图片服务错误: ${error.message}`, 500);
  }
}

// 处理API请求 - 返回JSON数据
async function handleApiRequest(request) {
  // 处理预检请求
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 200,
      headers: getCorsHeaders(),
    });
  }

  try {
    const url = new URL(request.url);
    const params = url.searchParams;
    
    // 获取查询参数
    const format = params.get('format') || 'js';
    const idx = params.get('idx') || '0';
    const n = Math.min(parseInt(params.get('n')) || 1, 8);
    const mkt = params.get('mkt') || 'zh-CN';
    const resolution = params.get('resolution') || '1920x1080';
    
    console.log(`API请求 - format: ${format}, idx: ${idx}, n: ${n}, mkt: ${mkt}`);
    
    // 参数验证
    if (!/^(js|xml)$/.test(format)) {
      return createErrorResponse('format参数只支持js或xml', 400);
    }
    
    if (!/^\d+$/.test(idx) || parseInt(idx) < 0 || parseInt(idx) > 7) {
      return createErrorResponse('idx参数必须是0-7的数字', 400);
    }
    
    // 获取Bing数据
    const data = await getBingImageData(idx, mkt, n, format);
    
    if (!data) {
      return createErrorResponse('无法获取Bing壁纸数据', 502);
    }
    
    // 构建响应
    const responseHeaders = {
      ...getCorsHeaders(),
      'Content-Type': format === 'js' ? 'application/json; charset=utf-8' : 'application/xml; charset=utf-8',
      'Cache-Control': 'public, max-age=3600, s-maxage=7200',
      'X-API-Version': '2.0.0',
      'X-Powered-By': 'EdgeOne-API',
    };
    
    const responseBody = format === 'js' ? JSON.stringify(data, null, 2) : data;
    
    console.log(`成功返回API数据，格式: ${format}`);
    
    return new Response(responseBody, {
      status: 200,
      headers: responseHeaders,
    });
    
  } catch (error) {
    console.error('API请求处理错误:', error);
    return createErrorResponse(`API服务错误: ${error.message}`, 500);
  }
}

// 获取Bing图片数据的通用函数 - 带重试机制
async function getBingImageData(idx, mkt, n, format = 'js') {
  const maxRetries = 3;
  const timeoutMs = 10000; // 10秒超时
  
  // 多个Bing API镜像地址，提高成功率
  const bingUrls = [
    `https://www.bing.com/HPImageArchive.aspx?format=${format}&idx=${idx}&n=${n}&mkt=${mkt}`,
    `https://cn.bing.com/HPImageArchive.aspx?format=${format}&idx=${idx}&n=${n}&mkt=${mkt}`,
    `https://global.bing.com/HPImageArchive.aspx?format=${format}&idx=${idx}&n=${n}&mkt=${mkt}`
  ];
  
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    for (let urlIndex = 0; urlIndex < bingUrls.length; urlIndex++) {
      try {
        const bingApiUrl = bingUrls[urlIndex];
        console.log(`尝试请求 (${attempt + 1}/${maxRetries}): ${bingApiUrl}`);
        
        // 使用AbortController设置超时
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
        
        const response = await fetch(bingApiUrl, {
          method: 'GET',
          signal: controller.signal,
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            'Accept': 'application/json, text/plain, */*',
            'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
            'Connection': 'keep-alive',
            'Cache-Control': 'no-cache',
            'Pragma': 'no-cache'
          },
          cf: {
            cacheTtl: 3600,
            cacheEverything: true,
            timeout: timeoutMs / 1000, // EdgeOne超时设置
          }
        });
        
        clearTimeout(timeoutId);
        
        if (!response.ok) {
          console.warn(`请求失败 ${response.status}: ${bingApiUrl}`);
          continue; // 尝试下一个URL
        }
        
        if (format !== 'js') {
          return await response.text();
        }
        
        const responseText = await response.text();
        console.log(`成功获取数据，长度: ${responseText.length}`);
        
        let data;
        try {
          data = JSON.parse(responseText);
        } catch (parseError) {
          console.error('JSON解析失败:', parseError);
          continue; // 尝试下一个URL
        }
        
        // 验证数据完整性
        if (!data || !data.images || !Array.isArray(data.images) || data.images.length === 0) {
          console.warn('数据格式不完整，尝试下一个URL');
          continue;
        }
        
        return data;
        
      } catch (error) {
        console.error(`请求错误 (${attempt + 1}/${maxRetries}, URL ${urlIndex + 1}): ${error.message}`);
        
        // 如果是最后一次尝试且是最后一个URL，抛出错误
        if (attempt === maxRetries - 1 && urlIndex === bingUrls.length - 1) {
          throw new Error(`所有请求都失败了: ${error.message}`);
        }
        
        // 短暂延迟后重试
        if (urlIndex === bingUrls.length - 1) {
          await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1)));
        }
      }
    }
  }
  
  throw new Error('无法从任何Bing API获取数据');
  
  // 处理和增强图片数据
  if (data.images && Array.isArray(data.images)) {
    data.images = data.images.map((image, index) => {
      const baseUrl = image.url.startsWith('http') ? image.url : `https://www.bing.com${image.url}`;
      const urlBase = `https://www.bing.com${image.urlbase}`;
      
      return {
        ...image,
        url: baseUrl,
        urlbase: urlBase,
        // 不同分辨率的图片URL
        resolutions: {
          thumbnail: `${urlBase}_400x240.jpg`,
          mobile: `${urlBase}_768x1366.jpg`,
          desktop: `${urlBase}_1920x1080.jpg`,
          uhd: `${urlBase}_UHD.jpg`,
        },
        // 直接访问图片的代理URL
        proxyUrls: {
          thumbnail: `${new URL('/', globalThis.location || 'https://example.com').href}?idx=${parseInt(idx) + index}&resolution=thumbnail&mkt=${mkt}`,
          mobile: `${new URL('/', globalThis.location || 'https://example.com').href}?idx=${parseInt(idx) + index}&resolution=mobile&mkt=${mkt}`,
          desktop: `${new URL('/', globalThis.location || 'https://example.com').href}?idx=${parseInt(idx) + index}&resolution=1920x1080&mkt=${mkt}`,
          uhd: `${new URL('/', globalThis.location || 'https://example.com').href}?idx=${parseInt(idx) + index}&resolution=uhd&mkt=${mkt}`,
        },
        downloadUrl: `${urlBase}_1920x1080.jpg`,
        previewUrl: `${urlBase}_400x240.jpg`,
        fetchTime: new Date().toISOString(),
        index: parseInt(idx) + index
      };
    });
    
    // 添加API元信息
    data.meta = {
      total: data.images.length,
      market: mkt,
      format: format,
      fetchTime: new Date().toISOString(),
      apiVersion: '2.0.0',
      usage: {
        api: 'GET /api/bing-wallpaper - 获取JSON数据',
        image: 'GET / - 直接获取图片',
        parameters: 'idx, mkt, resolution, n, format'
      }
    };
  }
  
  return data;
}

// 带重试机制的图片获取函数
async function fetchImageWithRetry(imageUrl, maxRetries = 3) {
  const timeoutMs = 15000; // 15秒超时
  
  // 图片可能的镜像URL
  const imageUrls = [
    imageUrl,
    imageUrl.replace('www.bing.com', 'cn.bing.com'),
    imageUrl.replace('www.bing.com', 'global.bing.com')
  ];
  
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    for (let urlIndex = 0; urlIndex < imageUrls.length; urlIndex++) {
      try {
        const currentUrl = imageUrls[urlIndex];
        console.log(`获取图片 (${attempt + 1}/${maxRetries}): ${currentUrl}`);
        
        // 设置超时控制
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
        
        const response = await fetch(currentUrl, {
          method: 'GET',
          signal: controller.signal,
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            'Referer': 'https://www.bing.com/',
            'Accept': 'image/webp,image/apng,image/jpeg,image/png,image/*,*/*;q=0.8',
            'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
            'Connection': 'keep-alive',
          },
          cf: {
            cacheTtl: 86400, // 缓存24小时
            cacheEverything: true,
            timeout: timeoutMs / 1000, // EdgeOne超时设置
            polish: 'lossless', // EdgeOne图片优化
            mirage: true, // EdgeOne自适应图片
          }
        });
        
        clearTimeout(timeoutId);
        
        if (response.ok) {
          console.log(`图片获取成功: ${response.status}, 大小: ${response.headers.get('content-length') || 'unknown'}`);
          return response;
        } else {
          console.warn(`图片请求失败 ${response.status}: ${currentUrl}`);
          continue;
        }
        
      } catch (error) {
        console.error(`图片获取错误 (${attempt + 1}/${maxRetries}, URL ${urlIndex + 1}): ${error.message}`);
        
        // 如果是最后一次尝试，抛出错误
        if (attempt === maxRetries - 1 && urlIndex === imageUrls.length - 1) {
          throw error;
        }
        
        // 短暂延迟后重试
        if (urlIndex === imageUrls.length - 1) {
          await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1)));
        }
      }
    }
  }
  
  throw new Error('所有图片URL都无法访问');
}

// 获取CORS头部
function getCorsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With',
    'Access-Control-Max-Age': '86400',
    'Access-Control-Expose-Headers': 'X-Image-Title, X-Image-Copyright, X-Image-Date, X-Resolution',
  };
}

// 创建错误响应
function createErrorResponse(message, status = 500) {
  const errorData = {
    error: true,
    message: message,
    status: status,
    timestamp: new Date().toISOString(),
    service: 'EdgeOne Bing Wallpaper Service'
  };
  
  return new Response(JSON.stringify(errorData, null, 2), {
    status: status,
    headers: {
      ...getCorsHeaders(),
      'Content-Type': 'application/json; charset=utf-8',
    },
  });
}
