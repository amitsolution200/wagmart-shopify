/**
 * Wagmart Shopify Theme Engine
 * High-performance, zero-dependency vanilla JavaScript handling:
 * - Shopify Ajax Cart API (fetch /cart.js, /cart/add.js, /cart/change.js, /cart/clear.js)
 * - Wishlist via localStorage & live state synchronization
 * - Predictive Search Modal & live filtering
 * - Quick View Modal with dynamic variant management
 * - Interactive Video Reels Modal with YouTube embed
 * - Hero Banner Carousel with autoplay, touch swipe, and cross-fade
 * - Product Carousel Scroll & Category Filter Pills
 * - FAQ Accordion with smooth transitions
 * - Mobile Navigation Drawer & Scroll-Spy
 */

(function () {
  'use strict';

  // Hydrate initial cart state synchronously from server JSON or localStorage (prevents empty-cart flash on /cart)
  function getInitialCartState() {
    let serverCart = null;
    try {
      const initialJsonEl = document.getElementById('wm-cart-initial-json');
      if (initialJsonEl) {
        serverCart = JSON.parse(initialJsonEl.textContent || 'null');
      }
    } catch (e) {}

    let localCart = null;
    try {
      localCart = JSON.parse(localStorage.getItem('wagmart_local_cart') || 'null');
    } catch (e) {}

    if (serverCart && Array.isArray(serverCart.items) && serverCart.items.length > 0) {
      return serverCart;
    }
    if (localCart && Array.isArray(localCart.items) && localCart.items.length > 0) {
      return localCart;
    }
    if (serverCart && Array.isArray(serverCart.items)) {
      return serverCart;
    }
    return { items: [], item_count: 0, total_price: 0 };
  }

  // State Management
  const WagmartState = {
    cart: getInitialCartState(),
    wishlist: JSON.parse(localStorage.getItem('wagmart_wishlist') || '[]'),
    currencySymbol: '₹',
  };

  // Format Money Helper (cents to currency) using the shop's money format when available
  function formatMoney(cents) {
    const value = Number(cents) || 0;
    const val = Math.round(value / 100);
    return WagmartState.currencySymbol + val.toLocaleString('en-IN');
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // =========================================================================
  // 1. AJAX CART INTEGRATION
  // =========================================================================
  const Cart = {
    _lastTrigger: null,
    _pendingPromise: null,

    setLoading(isLoading) {
      const drawer = document.getElementById('cart-drawer');
      if (drawer) {
        drawer.classList.toggle('is-loading', !!isLoading);
        const checkoutBtns = drawer.querySelectorAll('#cart-drawer-form button[type="submit"], [name="checkout"]');
        checkoutBtns.forEach((btn) => {
          btn.disabled = !!isLoading;
          if (isLoading) {
            btn.setAttribute('aria-busy', 'true');
          } else {
            btn.removeAttribute('aria-busy');
          }
        });
      }
    },

    notify(message) {
      const notice = document.querySelector('[data-cart-notice]');
      if (notice) notice.textContent = message || '';
    },

    _recalcLocalCart() {
      WagmartState.cart.item_count = WagmartState.cart.items.reduce(
        (sum, item) => sum + (Number(item.quantity) || 0),
        0
      );
      WagmartState.cart.total_price = WagmartState.cart.items.reduce(
        (sum, item) => sum + ((Number(item.final_price) || Number(item.price) || 0) * (Number(item.quantity) || 0)),
        0
      );
      try {
        localStorage.setItem('wagmart_local_cart', JSON.stringify(WagmartState.cart));
      } catch (e) {}
    },

    async fetch() {
      const seqAtStart = this._updateSeq || 0;
      let serverCart = null;
      try {
        const res = await fetch('/cart.js', { headers: { Accept: 'application/json' } });
        if (res.ok) {
          serverCart = await res.json();
        }
      } catch (err) {}

      // If a newer optimistic update occurred while /cart.js was in flight, ignore stale server response
      if ((this._updateSeq || 0) !== seqAtStart) {
        return;
      }

      if (!serverCart) {
        const initialJsonEl = document.getElementById('wm-cart-initial-json');
        if (initialJsonEl) {
          try {
            serverCart = JSON.parse(initialJsonEl.textContent);
          } catch (e) {}
        }
      }

      let localCart = null;
      try {
        localCart = JSON.parse(localStorage.getItem('wagmart_local_cart') || 'null');
      } catch (e) {}

      const validLocalItems =
        localCart && Array.isArray(localCart.items)
          ? localCart.items.filter(
              (i) => i && i._wm_v2 === true && (Number(i.quantity) || 0) > 0 && (i.title || i.product_title)
            )
          : [];

      if (serverCart && Array.isArray(serverCart.items)) {
        const existingIds = new Set(serverCart.items.map((item) => String(item.id)));
        const mockItems = validLocalItems.filter(
          (i) => (isNaN(Number(i.id)) || Number(i.id) <= 0) && !existingIds.has(String(i.id))
        );
        WagmartState.cart = serverCart;
        if (mockItems.length > 0) {
          WagmartState.cart.items.push(...mockItems);
        }
        this._recalcLocalCart();
      } else if (validLocalItems.length > 0) {
        WagmartState.cart = { items: validLocalItems, item_count: 0, total_price: 0 };
        this._recalcLocalCart();
      } else {
        WagmartState.cart = { items: [], item_count: 0, total_price: 0 };
        try {
          localStorage.removeItem('wagmart_local_cart');
        } catch (e) {}
      }

      this.render();
    },

    async add(variantId, quantity = 1, openDrawer = true, mockItem = null) {
      if (typeof openDrawer === 'object' && openDrawer !== null) {
        mockItem = openDrawer;
        openDrawer = true;
      }
      this.notify('');
      this.setLoading(true);

      const addPromise = (async () => {
        const targetQty = Math.max(1, Number(quantity) || 1);
        const targetStr = String(variantId != null ? variantId : '').trim();

        // 1. Instant optimistic update in local state
        let existing = WagmartState.cart.items.find(
          (i) =>
            String(i.id) === targetStr ||
            String(i.key) === targetStr ||
            (i.variant_id && String(i.variant_id) === targetStr) ||
            (i.product_id && String(i.product_id) === targetStr)
        );

        if (existing) {
          existing._wm_v2 = true;
          existing.quantity = Math.max(1, (Number(existing.quantity) || 1) + targetQty);
          const unitPrice = Number(existing.final_price) || Number(existing.price) || 0;
          existing.final_line_price = unitPrice * existing.quantity;
        } else {
          const priceVal = (mockItem && mockItem.price) || 0;
          const rawCompareVal = (mockItem && (mockItem.compare_at_price || mockItem.original_price)) || 0;
          const compareVal = rawCompareVal > priceVal ? rawCompareVal : 0;
          const itemTitle = (mockItem && (mockItem.name || mockItem.title)) || 'Product';
          const newItem = {
            _wm_v2: true,
            id: variantId,
            key: String(variantId),
            product_id: variantId,
            variant_id: variantId,
            title: itemTitle,
            product_title: itemTitle,
            variant_title: (mockItem && mockItem.variant_title) || 'Standard Pack',
            vendor: (mockItem && mockItem.vendor) || 'Wagmart',
            url: (mockItem && mockItem.url) || '/collections/all',
            price: priceVal,
            final_price: priceVal,
            compare_at_price: compareVal,
            original_price: compareVal,
            original_line_price: compareVal * targetQty,
            final_line_price: priceVal * targetQty,
            quantity: targetQty,
            max_stock: (mockItem && mockItem.max_stock) || 10,
            image: (mockItem && mockItem.image) || '',
          };
          WagmartState.cart.items.push(newItem);
        }

        this._recalcLocalCart();
        this.render();
        if (openDrawer) this.openDrawer();

        // 2. If it's a numeric Shopify variant, post to /cart/add.js
        if (!isNaN(Number(variantId)) && Number(variantId) > 0) {
          try {
            const res = await fetch('/cart/add.js', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Accept: 'application/json',
                'X-Requested-With': 'XMLHttpRequest',
              },
              body: JSON.stringify({ id: Number(variantId), quantity: targetQty }),
            });
            if (res.ok) {
              await this.fetch();
            } else {
              const errData = await res.json().catch(() => null);
              console.warn('Shopify cart add API warning:', res.status, errData);
              if (errData && errData.description) {
                this.notify(errData.description);
              }
            }
          } catch (err) {
            console.warn('Shopify cart API warning (using local cart):', err);
          }
        }
      })();

      this._pendingPromise = addPromise;
      try {
        await addPromise;
      } finally {
        if (this._pendingPromise === addPromise) {
          this._pendingPromise = null;
        }
        this.setLoading(false);
      }
      return true;
    },

    async update(keyOrId, quantity) {
      this.notify('');
      this._updateSeq = (this._updateSeq || 0) + 1;
      const seq = this._updateSeq;
      this._updateTimers = this._updateTimers || {};

      let targetQty = Math.max(0, parseInt(quantity, 10) || 0);
      const targetStr = String(keyOrId != null ? keyOrId : '').trim();

      // 1. Locate item in local state
      const itemIndex = WagmartState.cart.items.findIndex(
        (i) =>
          String(i.key) === targetStr ||
          String(i.id) === targetStr ||
          (i.variant_id && String(i.variant_id) === targetStr) ||
          (i.product_id && String(i.product_id) === targetStr)
      );
      const existingItem = itemIndex > -1 ? WagmartState.cart.items[itemIndex] : null;

      // 2. Resolve Shopify line change identifier
      let changeId = null;
      if (existingItem && existingItem.key && String(existingItem.key).includes(':')) {
        changeId = String(existingItem.key);
      } else if (targetStr.includes(':')) {
        changeId = targetStr;
      } else if (existingItem && existingItem.variant_id && !isNaN(Number(existingItem.variant_id)) && Number(existingItem.variant_id) > 0) {
        changeId = String(existingItem.variant_id);
      } else if (existingItem && existingItem.id && !isNaN(Number(existingItem.id)) && Number(existingItem.id) > 0) {
        changeId = String(existingItem.id);
      } else if (!isNaN(Number(targetStr)) && Number(targetStr) > 0) {
        changeId = targetStr;
      }

      // 3. Optimistic local state update
      window.WagmartMaxStock = window.WagmartMaxStock || {};
      if (!window._wagmartStockMapLoaded) {
        const mapEl = document.getElementById('wm-global-stock-map') || document.getElementById('cart-drawer-stock-map');
        if (mapEl) {
          try {
            Object.assign(window.WagmartMaxStock, JSON.parse(mapEl.textContent || '{}'));
            window._wagmartStockMapLoaded = true;
          } catch (e) {}
        }
      }
      const varKey = String((existingItem && (existingItem.variant_id || existingItem.id)) || keyOrId || '');
      const maxStock = typeof window.WagmartMaxStock[varKey] === 'number' ? window.WagmartMaxStock[varKey] : 99;
      const previousQty = existingItem ? Number(existingItem.quantity) || 1 : 0;
      if (targetQty > previousQty && targetQty > maxStock) {
        targetQty = maxStock;
      }

      if (itemIndex > -1) {
        if (targetQty <= 0) {
          WagmartState.cart.items.splice(itemIndex, 1);
        } else {
          WagmartState.cart.items[itemIndex].quantity = targetQty;
          const unitPrice =
            Number(WagmartState.cart.items[itemIndex].final_price) ||
            Number(WagmartState.cart.items[itemIndex].price) ||
            0;
          WagmartState.cart.items[itemIndex].final_line_price = unitPrice * targetQty;
        }
      } else if (targetQty > 0) {
        WagmartState.cart.items.push({
          id: keyOrId,
          key: String(keyOrId),
          product_id: keyOrId,
          variant_id: keyOrId,
          title: 'Product',
          product_title: 'Product',
          price: 79900,
          final_price: 79900,
          original_line_price: 79900,
          final_line_price: 79900 * targetQty,
          quantity: targetQty,
          image: '',
        });
      }

      this._recalcLocalCart();
      this.render();

      // 4. Debounced request to Shopify Ajax Cart API /cart/change.js (prevents rapid-click race conditions)
      if (!changeId) return true;
      const timerKey = String(changeId);
      if (this._updateTimers[timerKey]) {
        clearTimeout(this._updateTimers[timerKey]);
      }

      return new Promise((resolve) => {
        this._updateTimers[timerKey] = setTimeout(async () => {
          delete this._updateTimers[timerKey];
          try {
            const res = await fetch('/cart/change.js', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Accept: 'application/json',
                'X-Requested-With': 'XMLHttpRequest',
              },
              body: JSON.stringify({ id: changeId, quantity: targetQty }),
            });

            if (res.ok) {
              const serverCart = await res.json().catch(() => null);
              // Only apply serverCart if no newer click happened while this request was in flight
              if (seq === this._updateSeq && serverCart && Array.isArray(serverCart.items)) {
                const serverIds = new Set(serverCart.items.map((i) => String(i.id)));
                const mockItems = WagmartState.cart.items.filter(
                  (i) =>
                    i &&
                    (isNaN(Number(i.id)) || Number(i.id) <= 0) &&
                    !serverIds.has(String(i.id)) &&
                    (Number(i.quantity) || 0) > 0
                );
                WagmartState.cart = serverCart;
                if (mockItems.length > 0) {
                  WagmartState.cart.items.push(...mockItems);
                }
                this._recalcLocalCart();
                this.render();
              }
            } else {
              const errData = await res.json().catch(() => null);
              console.warn('Shopify cart change API response not ok:', res.status, errData);
              if (targetQty > previousQty && varKey) {
                window.WagmartMaxStock[varKey] = previousQty;
                const curIdx = WagmartState.cart.items.findIndex(
                  (i) => String(i.key) === targetStr || String(i.id) === targetStr || String(i.variant_id) === varKey
                );
                if (curIdx > -1 && WagmartState.cart.items[curIdx]) {
                  WagmartState.cart.items[curIdx].quantity = previousQty;
                }
                this._recalcLocalCart();
                this.render();
              }
            }
          } catch (err) {
            console.warn('Shopify cart change API error:', err);
          }
          resolve(true);
        }, 140);
      });
    },

    async clear() {
      this.setLoading(true);
      WagmartState.cart = { items: [], item_count: 0, total_price: 0 };
      try {
        localStorage.removeItem('wagmart_local_cart');
      } catch (e) {}
      this.render();
      try {
        await fetch('/cart/clear.js', { method: 'POST', headers: { Accept: 'application/json' } });
      } catch (err) {
        this.notify('Your cart could not be cleared.');
      }
      await this.fetch();
      this.setLoading(false);
    },

    ensureDrawer() {
      let drawer = document.getElementById('cart-drawer');
      if (drawer) return drawer;
      const isStaticPreview = window.location.pathname.endsWith('.html') || window.location.protocol === 'file:';
      const cartUrl = isStaticPreview ? './cart_preview.html' : '/cart';
      const shopUrl = isStaticPreview ? './collection_preview.html' : '/collections/all';
      const fallbackImg = isStaticPreview ? './assets/catalog-bath-massage-brush.webp' : '/assets/catalog-grooming-glove.webp';
      const wrap = document.createElement('div');
      wrap.innerHTML = `
        <div class="wm-cart" id="cart-drawer" aria-hidden="true" data-cart-drawer data-fallback-image="${fallbackImg}">
          <div class="wm-backdrop" data-close-cart></div>
          <div class="wm-cart__panel" role="dialog" aria-modal="true" aria-labelledby="WmCartTitle" tabindex="-1">
            <div class="wm-cart__head">
              <div class="wm-cart__head-left">
                <h2 class="wm-cart__title" id="WmCartTitle">Your cart</h2>
                <span class="wm-cart__badge" id="cart-drawer-total-qty" data-cart-total-qty>0</span>
              </div>
              <button type="button" class="wm-close-btn" data-close-cart aria-label="Close cart">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <line x1="18" y1="6" x2="6" y2="18"></line>
                  <line x1="6" y1="6" x2="18" y2="18"></line>
                </svg>
              </button>
            </div>
            <div id="cart-drawer-shipping-bar" class="wm-cart__shipping hidden" data-cart-drawer-shipping>
              <p class="wm-cart__shipping-text" data-cart-drawer-shipping-text>Congratulations! You qualify for Free Shipping</p>
              <div class="wm-cart__shipping-track" role="progressbar" aria-valuenow="100" aria-valuemin="0" aria-valuemax="100" aria-label="Free shipping progress">
                <div class="wm-cart__shipping-fill" data-cart-drawer-shipping-fill style="width: 100%;"></div>
              </div>
            </div>
            <div class="wm-cart__progress" aria-hidden="true"></div>
            <div class="wm-cart__body">
              <p class="wm-cart__notice" role="alert" data-cart-notice></p>
              <div id="cart-drawer-empty" class="wm-cart__empty">
                <p class="wm-cart__empty-title">Your cart is empty</p>
                <a class="wm-cart__empty-btn" href="${shopUrl}">Shop all products</a>
              </div>
              <ul id="cart-drawer-items" class="wm-cart__items hidden" aria-label="Cart items"></ul>
            </div>
            <div id="cart-drawer-footer" class="wm-cart__foot hidden">
              <div class="wm-cart__subtotal-row">
                <span class="wm-cart__subtotal-label">Subtotal</span>
                <span class="wm-cart__subtotal-val" id="cart-drawer-subtotal">₹0</span>
              </div>
              <form action="${cartUrl}" method="post" id="cart-drawer-form" class="wm-cart__actions">
                <a href="${cartUrl}" class="wm-cart__view-btn" aria-label="View Cart" title="View Cart">
                  <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <circle cx="8" cy="21" r="1"/>
                    <circle cx="19" cy="21" r="1"/>
                    <path d="M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12"/>
                  </svg>
                </a>
                <button type="submit" name="checkout" class="wm-cart__checkout-btn">Checkout</button>
              </form>
            </div>
          </div>
        </div>
      `;
      drawer = wrap.firstElementChild;
      document.body.appendChild(drawer);
      return drawer;
    },

    openDrawer() {
      const drawer = this.ensureDrawer();
      if (!drawer) return;
      this.render();
      if (!drawer.classList.contains('is-open')) {
        this._lastTrigger = document.activeElement;
      }
      document.dispatchEvent(new CustomEvent('wagmart:overlay-open', { detail: { id: 'cart-drawer' } }));
      requestAnimationFrame(() => {
        drawer.classList.add('is-open');
        drawer.setAttribute('aria-hidden', 'false');
        document.querySelectorAll('[data-open-cart]').forEach((b) => b.setAttribute('aria-expanded', 'true'));
        document.body.classList.add('overflow-hidden');
        document.body.style.overflow = 'hidden';
        const panel = drawer.querySelector('[role="dialog"]');
        if (panel) setTimeout(() => panel.focus({ preventScroll: true }), 60);
      });
    },

    closeDrawer() {
      const drawer = document.getElementById('cart-drawer');
      if (!drawer || !drawer.classList.contains('is-open')) return;
      drawer.classList.remove('is-open');
      drawer.setAttribute('aria-hidden', 'true');
      document.querySelectorAll('[data-open-cart]').forEach((b) => b.setAttribute('aria-expanded', 'false'));
      document.body.classList.remove('overflow-hidden');
      document.body.style.overflow = '';
      if (this._lastTrigger && typeof this._lastTrigger.focus === 'function') {
        this._lastTrigger.focus({ preventScroll: true });
      }
      this._lastTrigger = null;
    },

    render() {
      // Update badge counts across page
      const count = WagmartState.cart.item_count || 0;
      document.querySelectorAll('[data-cart-count], #header-cart-count, #cart-counter').forEach((el) => {
        el.textContent = count;
        if (count > 0) {
          el.classList.remove('hidden');
        } else {
          el.classList.add('hidden');
        }
      });
      document.querySelectorAll('[data-cart-count-label]').forEach((el) => {
        el.textContent = `${count} ${count === 1 ? 'item' : 'items'} in cart`;
      });

      // Update drawer elements
      const listContainer = document.getElementById('cart-drawer-items');
      const emptyContainer = document.getElementById('cart-drawer-empty');
      const footerContainer = document.getElementById('cart-drawer-footer');
      const upsellContainer = document.getElementById('cart-drawer-upsell');
      const shippingBar = document.getElementById('cart-drawer-shipping-bar');
      const subtotalEl = document.getElementById('cart-drawer-subtotal');
      const totalQuantityEl = document.getElementById('cart-drawer-total-qty');

      if (totalQuantityEl) totalQuantityEl.textContent = count;
      if (listContainer) {
        if (WagmartState.cart.items.length === 0) {
          listContainer.classList.add('hidden');
          listContainer.innerHTML = '';
          if (footerContainer) footerContainer.classList.add('hidden');
          if (upsellContainer) upsellContainer.classList.add('hidden');
          if (shippingBar) shippingBar.classList.add('hidden');
          if (emptyContainer) emptyContainer.classList.remove('hidden');
        } else {
          if (emptyContainer) emptyContainer.classList.add('hidden');
          listContainer.classList.remove('hidden');
          if (footerContainer) footerContainer.classList.remove('hidden');
          if (shippingBar) shippingBar.classList.remove('hidden');
          if (upsellContainer) {
            upsellContainer.classList.remove('hidden');
            const cards = Array.from(upsellContainer.querySelectorAll('[data-upsell-card]'));
            const inCartIds = new Set(
              WagmartState.cart.items
                .flatMap((i) => [String(i.id || ''), String(i.variant_id || ''), String(i.product_id || '')])
                .filter(Boolean)
            );
            let visibleCount = 0;
            cards.forEach((c) => {
              const pId = String(c.getAttribute('data-upsell-product-id') || '');
              const vId = String(c.getAttribute('data-upsell-variant-id') || '');
              const alreadyIn = (pId && inCartIds.has(pId)) || (vId && inCartIds.has(vId));
              c.hidden = alreadyIn;
              if (!alreadyIn) visibleCount++;
            });
            if (visibleCount === 0 && cards.length > 0) {
              cards.forEach((c) => {
                c.hidden = false;
              });
            }
          }

          let totalPriceInr = 0;
          let totalCompInr = 0;

          window.WagmartMaxStock = window.WagmartMaxStock || {};
          if (!window._wagmartStockMapLoaded) {
            const mapEl = document.getElementById('wm-global-stock-map') || document.getElementById('cart-drawer-stock-map');
            if (mapEl) {
              try {
                Object.assign(window.WagmartMaxStock, JSON.parse(mapEl.textContent || '{}'));
                window._wagmartStockMapLoaded = true;
              } catch (e) {}
            }
          }

          // Check if existing DOM rows match current items (so we can patch in-place without re-mounting images/buttons)
          const existingRows = Array.from(listContainer.querySelectorAll('li.wm-line[data-cart-item-id]'));
          const canPatchInPlace =
            existingRows.length === WagmartState.cart.items.length &&
            WagmartState.cart.items.every((item, idx) => {
              const rowKey = existingRows[idx].getAttribute('data-cart-item-id') || '';
              const itemKey = String(item.key || item.id || '');
              const rowBase = rowKey.split(':')[0];
              const itemBase = itemKey.split(':')[0];
              return Boolean(rowBase && rowBase === itemBase);
            });

          if (canPatchInPlace) {
            WagmartState.cart.items.forEach((item, idx) => {
              const row = existingRows[idx];
              const key = String(item.key || item.id);
              const unitPriceCents = Number(item.final_price || item.price || 0);
              const unitPriceInr = Math.round(unitPriceCents / 100);
              const rawCompCents = Number(item.compare_at_price || item.original_price || 0);
              const unitCompInr =
                rawCompCents > unitPriceCents
                  ? Math.round(rawCompCents / 100)
                  : 0;
              const qtyNum = Number(item.quantity) || 1;
              const itemVarKey = String(item.variant_id || item.id || '');
              const itemMaxStock =
                typeof window.WagmartMaxStock[itemVarKey] === 'number'
                  ? window.WagmartMaxStock[itemVarKey]
                  : 99;
              const isPlusDisabled = qtyNum >= itemMaxStock;
              const linePriceInr = unitPriceInr * qtyNum;
              const lineCompInr = unitCompInr > unitPriceInr ? unitCompInr * qtyNum : linePriceInr;
              totalPriceInr += linePriceInr;
              totalCompInr += lineCompInr;

              row.setAttribute('data-cart-item-id', key);
              row.setAttribute('data-max-qty', String(itemMaxStock));
              row.querySelectorAll('[data-cart-qty-btn]').forEach((b) => b.setAttribute('data-key', key));
              const rmBtn = row.querySelector('[data-cart-remove]');
              if (rmBtn) rmBtn.setAttribute('data-cart-remove', key);
              const qtyOut = row.querySelector('.wm-line__qty-val');
              if (qtyOut && qtyOut.textContent !== String(qtyNum)) {
                qtyOut.textContent = String(qtyNum);
              }
              const plusBtn = row.querySelector('[data-cart-qty-btn="1"]');
              if (plusBtn) plusBtn.disabled = isPlusDisabled;
              const priceEl = row.querySelector('.wm-line__price');
              if (priceEl) priceEl.textContent = `₹${linePriceInr.toLocaleString('en-IN')}`;
              const compEl = row.querySelector('.wm-line__compare-price');
              if (compEl) {
                if (lineCompInr > linePriceInr) {
                  compEl.textContent = `₹${lineCompInr.toLocaleString('en-IN')}`;
                  compEl.hidden = false;
                } else {
                  compEl.textContent = '';
                  compEl.hidden = true;
                }
              }
            });
          } else {
            listContainer.innerHTML = WagmartState.cart.items
              .map((item) => {
                const key = escapeHtml(item.key || item.id);
                const title = escapeHtml(item.product_title || item.title);
                const url = escapeHtml(item.url || '#');
                const drawerFallback = document.getElementById('cart-drawer')?.getAttribute('data-fallback-image') || '';
                const rawImage = item.featured_image?.url || item.image || drawerFallback;
                const imageSrc = rawImage
                  ? escapeHtml(rawImage + (rawImage.includes('?') ? '&' : '?') + 'width=200')
                  : '';
                const variant =
                  item.product_has_only_default_variant || !item.variant_title
                    ? ''
                    : `<p class="wm-line__variant">${escapeHtml(item.variant_title)}</p>`;
                const props =
                  item.properties && typeof item.properties === 'object'
                    ? Object.entries(item.properties)
                        .filter(([k, v]) => v && !String(k).startsWith('_'))
                        .map(([k, v]) => `<p class="wm-line__variant">${escapeHtml(k)}: ${escapeHtml(v)}</p>`)
                        .join('')
                    : '';
                const unitPriceCents = Number(item.final_price || item.price || 0);
                const unitPriceInr = Math.round(unitPriceCents / 100);
                const rawCompCents = Number(item.compare_at_price || item.original_price || 0);
                const unitCompInr =
                  rawCompCents > unitPriceCents
                    ? Math.round(rawCompCents / 100)
                    : 0;
                const qtyNum = Number(item.quantity) || 1;
                const itemVarKey = String(item.variant_id || item.id || '');
                const itemMaxStock =
                  typeof window.WagmartMaxStock[itemVarKey] === 'number'
                    ? window.WagmartMaxStock[itemVarKey]
                    : 99;
                const isPlusDisabled = qtyNum >= itemMaxStock;
                const linePriceInr = unitPriceInr * qtyNum;
                const lineCompInr = unitCompInr > unitPriceInr ? unitCompInr * qtyNum : linePriceInr;
                totalPriceInr += linePriceInr;
                totalCompInr += lineCompInr;

                return `
                <li class="wm-line" data-cart-item-id="${key}" data-max-qty="${itemMaxStock}">
                  <a class="wm-line__media" href="${url}" tabindex="-1" aria-hidden="true">
                    ${imageSrc ? `<img src="${imageSrc}" alt="${title}" width="72" height="72" loading="eager" onerror="this.onerror=null;if('${drawerFallback}')this.src='${drawerFallback}';">` : ''}
                  </a>
                  <div class="wm-line__details">
                    <div class="wm-line__top">
                      <a class="wm-line__title" href="${url}">${title}</a>
                      ${variant}${props}
                    </div>
                    <div class="wm-line__actions-row">
                      <div class="wm-line__stepper">
                        <button type="button" class="wm-line__stepper-btn" data-cart-qty-btn="-1" data-key="${key}" aria-label="Decrease quantity">
                          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <line x1="5" y1="12" x2="19" y2="12"></line>
                          </svg>
                        </button>
                        <output class="wm-line__qty-val" aria-live="polite">${qtyNum}</output>
                        <button type="button" class="wm-line__stepper-btn" data-cart-qty-btn="1" data-key="${key}" aria-label="Increase quantity" ${isPlusDisabled ? 'disabled' : ''}>
                          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <line x1="12" y1="5" x2="12" y2="19"></line>
                            <line x1="5" y1="12" x2="19" y2="12"></line>
                          </svg>
                        </button>
                      </div>
                      <div class="wm-line__right-group">
                        <div class="wm-line__price-group">
                          <span class="wm-line__price">₹${linePriceInr.toLocaleString('en-IN')}</span>
                          ${lineCompInr > linePriceInr ? `<s class="wm-line__compare-price">₹${lineCompInr.toLocaleString('en-IN')}</s>` : ''}
                        </div>
                        <button type="button" class="wm-line__remove-btn" data-cart-remove="${key}" aria-label="Remove ${title}">
                          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <polyline points="3 6 5 6 21 6"></polyline>
                            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
                            <line x1="10" y1="11" x2="10" y2="17"></line>
                            <line x1="14" y1="11" x2="14" y2="17"></line>
                          </svg>
                        </button>
                      </div>
                    </div>
                  </div>
                </li>
              `;
              })
              .join('');
          }

          if (subtotalEl) {
            const subCompHtml = totalCompInr > totalPriceInr ? ` <s class="wm-cart__subtotal-compare">₹${totalCompInr.toLocaleString('en-IN')}</s>` : '';
            subtotalEl.innerHTML = `<span class="wm-cart__subtotal-price">₹${totalPriceInr.toLocaleString('en-IN')}</span>${subCompHtml}`;
          }

          if (shippingBar) {
            const threshold = Number(shippingBar.getAttribute('data-free-shipping-threshold')) || 1000;
            const shipText = shippingBar.querySelector('[data-cart-drawer-shipping-text]');
            const shipFill = shippingBar.querySelector('[data-cart-drawer-shipping-fill]');
            const shipTrack = shippingBar.querySelector('.wm-cart__shipping-track');
            const pct = threshold > 0 ? Math.min(100, Math.max(0, Math.round((totalPriceInr / threshold) * 100))) : 100;
            const remaining = Math.max(0, threshold - totalPriceInr);
            if (shipFill) shipFill.style.width = `${pct}%`;
            if (shipTrack) shipTrack.setAttribute('aria-valuenow', String(pct));
            if (shipText) {
              if (remaining <= 0) {
                shipText.innerHTML = 'Congratulations! You qualify for Free Shipping';
              } else {
                shipText.innerHTML = `Spend <strong>₹${remaining.toLocaleString('en-IN')}</strong> more to qualify for Free Shipping`;
              }
            }
          }
        }
      }

      // Update Product Card Steppers across page
      document.querySelectorAll('[data-product-card]').forEach((card) => {
        const prodId = card.getAttribute('data-product-id');
        if (!prodId) return;
        const cartItem = WagmartState.cart.items.find(
          (i) =>
            String(i.id) === String(prodId) ||
            (i.variant_id && String(i.variant_id) === String(prodId)) ||
            (i.product_id && String(i.product_id) === String(prodId))
        );
        const qty = cartItem ? Number(cartItem.quantity) || 0 : 0;
        const addBtn = card.querySelector('[data-add-to-cart]');
        const stepper = card.querySelector('[data-card-stepper]');
        const qtyDisplay = card.querySelector('[data-card-qty]');

        if (addBtn && stepper) {
          if (qty > 0) {
            addBtn.classList.add('hidden');
            addBtn.hidden = true;
            addBtn.style.setProperty('display', 'none', 'important');
            stepper.classList.remove('hidden');
            stepper.hidden = false;
            stepper.style.removeProperty('display');
            if (qtyDisplay) qtyDisplay.textContent = qty;
            const cardPlusBtn = stepper.querySelector('[data-card-stepper-btn][data-delta="1"]');
            if (cardPlusBtn) {
              const cardMaxStock =
                typeof window.WagmartMaxStock?.[String(prodId)] === 'number'
                  ? window.WagmartMaxStock[String(prodId)]
                  : parseInt(card.getAttribute('data-max-qty') || card.getAttribute('data-stock') || '99', 10) || 99;
              cardPlusBtn.disabled = qty >= cardMaxStock;
            }
          } else {
            addBtn.classList.remove('hidden');
            addBtn.hidden = false;
            addBtn.style.removeProperty('display');
            stepper.classList.add('hidden');
            stepper.hidden = true;
            stepper.style.setProperty('display', 'none', 'important');
          }
        }
      });

      document.dispatchEvent(new CustomEvent('wagmart:cart-updated', { detail: WagmartState.cart }));
    },
  };

  // =========================================================================
  // 2. WISHLIST INTEGRATION (LocalStorage)
  // =========================================================================
  const Wishlist = {
    sanitize() {
      if (!Array.isArray(WagmartState.wishlist)) {
        WagmartState.wishlist = [];
      }
      const beforeLen = WagmartState.wishlist.length;
      const seen = new Set();
      WagmartState.wishlist = WagmartState.wishlist.filter((p) => {
        if (!p || !p.id) return false;
        const cleanName = String(p.name || p.title || '').trim();
        if (!cleanName || cleanName.toLowerCase() === 'undefined' || cleanName.toLowerCase() === 'null') {
          return false;
        }
        const key = String(p.id);
        if (seen.has(key)) return false;
        seen.add(key);
        p.id = key;
        p.name = cleanName;
        const rawDisp = String(p.priceDisplay || p.price || '').trim();
        if (!rawDisp || rawDisp.toLowerCase().includes('undefined') || rawDisp.toLowerCase().includes('null')) {
          p.priceDisplay = '';
        } else {
          p.priceDisplay = rawDisp.startsWith('₹') ? rawDisp : '₹' + rawDisp.replace(/[^\d.,]/g, '');
        }
        if (p.image && (String(p.image).toLowerCase() === 'undefined' || String(p.image).toLowerCase() === 'null')) {
          p.image = '';
        }
        return true;
      });
      if (WagmartState.wishlist.length !== beforeLen) {
        this.save();
      }
    },

    init() {
      this.sanitize();
      this.render();
    },

    toggle(product) {
      if (!product || !product.id) return;
      const idStr = String(product.id);
      const index = WagmartState.wishlist.findIndex((p) => String(p.id) === idStr);
      if (index > -1) {
        WagmartState.wishlist.splice(index, 1);
      } else {
        const cleanName = String(product.name || product.title || '').trim();
        if (!cleanName || cleanName.toLowerCase() === 'undefined') return;
        const rawPrice = String(product.priceDisplay || product.price || '').trim();
        const priceDisplay =
          rawPrice && !rawPrice.toLowerCase().includes('undefined')
            ? rawPrice.startsWith('₹')
              ? rawPrice
              : '₹' + rawPrice.replace(/[^\d.,]/g, '')
            : '';
        WagmartState.wishlist.push({
          id: idStr,
          name: cleanName,
          price: product.price || priceDisplay,
          priceDisplay,
          image: product.image && String(product.image) !== 'undefined' ? String(product.image) : '',
          url: product.url || '',
        });
      }
      this.save();
      this.render();
    },

    remove(productId) {
      const idStr = String(productId || '');
      WagmartState.wishlist = WagmartState.wishlist.filter((p) => String(p.id) !== idStr);
      this.save();
      this.render();
    },

    clear() {
      WagmartState.wishlist = [];
      this.save();
      this.render();
    },

    save() {
      localStorage.setItem('wagmart_wishlist', JSON.stringify(WagmartState.wishlist));
    },

    open() {
      const modal = document.getElementById('wishlist-modal');
      if (modal) {
        modal.classList.remove('hidden');
        document.body.classList.add('overflow-hidden');
      }
    },

    close() {
      const modal = document.getElementById('wishlist-modal');
      if (modal) {
        modal.classList.add('hidden');
        document.body.classList.remove('overflow-hidden');
      }
    },

    render() {
      const count = WagmartState.wishlist.length;
      document.querySelectorAll('[data-wishlist-count]').forEach((el) => {
        el.textContent = count;
        if (count > 0) {
          el.classList.remove('hidden');
        } else {
          el.classList.add('hidden');
        }
      });
      document.querySelectorAll('[data-wishlist-drawer-count]').forEach((el) => {
        el.textContent = String(count);
      });
      document.querySelectorAll('[data-wishlist-drawer-label]').forEach((el) => {
        el.textContent = count === 1 ? 'item saved' : 'items saved';
      });
      document.querySelectorAll('[data-wishlist-clear]').forEach((el) => {
        el.classList.toggle('hidden', count === 0);
      });

      // Update wishlist heart icons on all product cards
      document.querySelectorAll('[data-product-card]').forEach((card) => {
        const prodId = card.getAttribute('data-product-id');
        const isWishlisted = WagmartState.wishlist.some((p) => p.id == prodId);
        const wishBtn = card.querySelector('[data-wishlist-btn], [data-wishlist-toggle]');
        const heartSvg = wishBtn ? wishBtn.querySelector('svg') : null;
        if (wishBtn) {
          wishBtn.classList.toggle('is-wishlisted', isWishlisted);
          wishBtn.classList.toggle('is-active', isWishlisted);
        }
        if (heartSvg) {
          if (isWishlisted) {
            heartSvg.classList.add('fill-[#EF4444]', 'text-[#EF4444]', 'scale-105');
            heartSvg.setAttribute('fill', '#EF4444');
            heartSvg.setAttribute('stroke', '#EF4444');
            heartSvg.style.fill = '#EF4444';
            heartSvg.style.stroke = '#EF4444';
            heartSvg.style.color = '#EF4444';
            heartSvg.classList.remove('text-neutral-700');
          } else {
            heartSvg.classList.remove('fill-[#EF4444]', 'fill-[#E11D48]', 'text-[#EF4444]', 'text-[#E11D48]', 'scale-105');
            heartSvg.setAttribute('fill', 'none');
            heartSvg.setAttribute('stroke', 'currentColor');
            heartSvg.style.fill = 'none';
            heartSvg.style.stroke = '';
            heartSvg.style.color = '';
            heartSvg.classList.add('text-neutral-700');
          }
        }
      });

      // Also sync PDP wishlist buttons
      document.querySelectorAll('[data-pdp-wishlist]').forEach((btn) => {
        const prodId =
          btn.getAttribute('data-product-id') ||
          btn.closest('[data-product-id]')?.getAttribute('data-product-id') ||
          document.querySelector('[data-pdp-product-id]')?.getAttribute('data-pdp-product-id') ||
          'pet-grooming-glove';
        const isWishlisted = WagmartState.wishlist.some((p) => String(p.id) === String(prodId));
        btn.classList.toggle('is-active', isWishlisted);
        btn.classList.toggle('is-wishlisted', isWishlisted);
        btn.setAttribute('aria-pressed', String(isWishlisted));
        btn.setAttribute('aria-label', isWishlisted ? 'Remove from wishlist' : 'Add to wishlist');
        const heartSvg = btn.querySelector('svg');
        if (heartSvg) {
          if (isWishlisted) {
            heartSvg.setAttribute('fill', '#EF4444');
            heartSvg.setAttribute('stroke', '#EF4444');
            heartSvg.style.fill = '#EF4444';
            heartSvg.style.stroke = '#EF4444';
            heartSvg.style.color = '#EF4444';
          } else {
            heartSvg.setAttribute('fill', 'none');
            heartSvg.setAttribute('stroke', 'currentColor');
            heartSvg.style.fill = 'none';
            heartSvg.style.stroke = '';
            heartSvg.style.color = '';
          }
        }
      });

      // Update Wishlist Drawer Content
      const listContainer = document.getElementById('wishlist-items-container');
      const emptyContainer = document.getElementById('wishlist-empty-state');
      const modalEl = document.getElementById('wishlist-modal');
      const fallbackImg = modalEl?.getAttribute('data-fallback-img') || '';
      if (!listContainer) return;

      if (count === 0) {
        listContainer.classList.add('hidden');
        listContainer.innerHTML = '';
        if (emptyContainer) emptyContainer.classList.remove('hidden');
      } else {
        if (emptyContainer) emptyContainer.classList.add('hidden');
        listContainer.classList.remove('hidden');

        listContainer.innerHTML = WagmartState.wishlist
          .map((prod) => {
            const safeId = escapeHtml(String(prod.id));
            const safeName = escapeHtml(String(prod.name || 'Wagmart Product'));
            const safePrice = escapeHtml(String(prod.priceDisplay || ''));
            const imgSrc = prod.image || fallbackImg;
            const safeImg = escapeHtml(String(imgSrc));
            const safeFallback = escapeHtml(String(fallbackImg));
            const safeUrl = prod.url ? escapeHtml(String(prod.url)) : '';
            const titleHtml = safeUrl
              ? `<a href="${safeUrl}" class="wm-wishlist-line__title">${safeName}</a>`
              : `<span class="wm-wishlist-line__title">${safeName}</span>`;
            return `
            <li class="wm-wishlist-line" data-wishlist-item="${safeId}">
              <div class="wm-line__media">
                ${safeImg ? `<img src="${safeImg}" alt="${safeName}" loading="lazy" onerror="this.onerror=null;${safeFallback ? `this.src='${safeFallback}';` : "this.style.display='none';"}">` : ''}
              </div>
              <div class="wm-line__details">
                <div class="wm-line__top">
                  ${titleHtml}
                </div>
                <div class="wm-wishlist-line__bottom">
                  ${safePrice ? `<span class="wm-wishlist-line__price">${safePrice}</span>` : '<span></span>'}
                  <div class="wm-wishlist-line__actions">
                    <button type="button" class="wm-wishlist-line__icon-btn" data-wishlist-add-cart="${safeId}" title="Move to cart" aria-label="Move ${safeName} to cart">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <circle cx="8" cy="21" r="1"></circle>
                        <circle cx="19" cy="21" r="1"></circle>
                        <path d="M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12"></path>
                      </svg>
                    </button>
                    <button type="button" class="wm-wishlist-line__icon-btn wm-wishlist-line__icon-btn--delete" data-wishlist-remove="${safeId}" title="Remove from wishlist" aria-label="Remove ${safeName} from wishlist">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <path d="M3 6h18"></path>
                        <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"></path>
                        <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"></path>
                        <line x1="10" x2="10" y1="11" y2="17"></line>
                        <line x1="14" x2="14" y1="11" y2="17"></line>
                      </svg>
                    </button>
                  </div>
                </div>
              </div>
            </li>
          `;
          })
          .join('');
      }
    },
  };

  // =========================================================================
  // 4. UNIFIED QUICK VIEW DRAWER CONTROLLER (#wm-quick-view-modal)
  // =========================================================================
  const QuickView = {
    get modal() {
      return document.getElementById('wm-quick-view-modal') || document.getElementById('quick-view-modal');
    },

    activeCard: null,
    lastTrigger: null,
    _closeTimer: null,
    _isSubmitting: false,
    _boundSwipe: false,
    images: [],
    currentImageIndex: 0,
    variants: [],
    options: [],
    selectedOptions: [],
    selectedVariantId: '',
    isAvailable: true,
    currentProduct: {
      id: '',
      title: '',
      category: '',
      sku: '',
      priceVal: 0,
      compareVal: 0,
      image: '',
      url: '/collections/all',
      desc: '',
    },

    // Strip unwanted kilogram / gram / per-kg pricing labels from Quick View display strings
    sanitizeWeightText(str) {
      if (!str) return '';
      return String(str)
        .replace(/\(\s*\d+(?:\.\d+)?\s*(?:kg|g|gm|grams|kilograms|lb|lbs)\s*\)/gi, '')
        .replace(/₹\s*\d+(?:,\d+)*(?:\.\d+)?\s*\/\s*(?:\d+\s*)?(?:kg|g|gm|500g|100g)\b/gi, '')
        .replace(/\b\d+(?:\.\d+)?\s*(?:kg|kilograms)\b/gi, '')
        .replace(/\s{2,}/g, ' ')
        .trim();
    },

    // Detect if an option group or option value is a weight/kilogram selector that must be hidden
    isWeightOption(optionName, values) {
      const nameNorm = String(optionName || '').trim().toLowerCase();
      if (
        nameNorm === 'weight' ||
        nameNorm.includes('weight') ||
        nameNorm.includes('kilogram') ||
        nameNorm === 'kg' ||
        nameNorm.includes('pack weight')
      ) {
        return true;
      }
      const weightPattern = /\b\d+(?:\.\d+)?\s*(?:kg|g|gm|grams|kilograms|lb|lbs)\b|\/\s*(?:\d+\s*)?(?:kg|g|500g)/i;
      if (Array.isArray(values) && values.some((v) => weightPattern.test(String(v || '')))) {
        return true;
      }
      return false;
    },

    deriveSku(title, prodId, rawSku) {
      if (rawSku && String(rawSku).trim()) {
        return this.sanitizeWeightText(String(rawSku).trim());
      }
      const words = String(title || 'Pet Care')
        .replace(/[^a-zA-Z0-9\s]/g, '')
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      const prefix = words
        .slice(0, 3)
        .map((w) => w.charAt(0).toUpperCase())
        .join('') || 'WM';
      const numMatch = String(prodId || '').match(/\d+/);
      const suffix = numMatch ? String(numMatch[0]).slice(-3).padStart(3, '0') : '001';
      return `${prefix}-${suffix}`;
    },

    normalizeImageKey(src) {
      if (!src || typeof src !== 'string') return '';
      const cleanPath = src
        .trim()
        .replace(/^https?:/i, '')
        .split('?')[0]
        .split('#')[0];
      const filePart = cleanPath.split('/').pop() || cleanPath;
      return filePart
        .replace(/_(?:\d+x\d*|\d*x\d+|small|compact|medium|large|grande|master|original)(?=\.[a-z0-9]+$)/i, '')
        .toLowerCase();
    },

    toSizedImageUrl(src, width = 800) {
      if (!src || typeof src !== 'string') return '';
      let clean = src.trim();
      if (clean.startsWith('//')) {
        const isLocal = clean.startsWith('//127.0.0.1') || clean.startsWith('//localhost');
        clean = (isLocal ? window.location.protocol : 'https:') + clean;
      }
      if (!clean.includes('cdn.shopify.com') && !clean.includes('/cdn/shop/')) return clean;
      try {
        const u = new URL(clean, window.location.origin);
        u.searchParams.set('width', String(width));
        return u.toString();
      } catch (e) {
        return clean;
      }
    },

    buildGalleryImages(primaryImg, card, extraImages) {
      const list = [];
      const seenKeys = new Set();
      const addUnique = (src) => {
        if (!src || typeof src !== 'string') return;
        const clean = src.trim();
        if (!clean || clean === '#' || clean.endsWith('/undefined')) return;
        const sized = this.toSizedImageUrl(clean, 800);
        const key = this.normalizeImageKey(sized);
        if (!key || seenKeys.has(key)) return;
        seenKeys.add(key);
        list.push(sized);
      };

      // Add Shopify product.images (extraImages) first so exact Shopify Admin image order is preserved without duplicates
      if (Array.isArray(extraImages)) {
        extraImages.forEach(addUnique);
      } else if (typeof extraImages === 'string' && extraImages.trim()) {
        extraImages.split('|').forEach(addUnique);
      }

      addUnique(primaryImg);

      if (list.length === 0 && card && card.querySelector) {
        const primaryEl = card.querySelector('.wm-plp-card__img--primary, img');
        if (primaryEl) {
          const s = primaryEl.getAttribute('src');
          if (s) addUnique(s);
        }
      }

      return list.slice(0, 8);
    },

    renderGallery() {
      const modal = this.modal;
      if (!modal) return;

      const qvImg = modal.querySelector('[data-qv-image]');
      const thumbsWrap = modal.querySelector('[data-qv-thumbs]');
      const pagerWrap = modal.querySelector('[data-qv-pager]');
      const dotsWrap = modal.querySelector('[data-qv-dots]');
      const prevBtn = modal.querySelector('[data-qv-prev]');
      const nextBtn = modal.querySelector('[data-qv-next]');

      const imgs = this.images.length > 0 ? this.images : [this.currentProduct.image].filter(Boolean);
      const count = imgs.length;
      if (this.currentImageIndex >= count || this.currentImageIndex < 0) {
        this.currentImageIndex = 0;
      }

      const activeSrc = imgs[this.currentImageIndex] || '';
      if (qvImg) {
        if (activeSrc) {
          if (qvImg.getAttribute('src') !== activeSrc) {
            qvImg.removeAttribute('src');
            qvImg.src = activeSrc;
          }
          qvImg.alt = `${this.currentProduct.title} - view ${this.currentImageIndex + 1}`;
        } else {
          qvImg.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
          qvImg.alt = this.currentProduct.title || 'Product preview';
        }
      }

      if (pagerWrap) pagerWrap.hidden = true;
      if (prevBtn) prevBtn.hidden = count <= 1;
      if (nextBtn) nextBtn.hidden = count <= 1;

      if (thumbsWrap) {
        if (count === 0) {
          thumbsWrap.hidden = true;
          thumbsWrap.innerHTML = '';
        } else {
          thumbsWrap.hidden = false;
          thumbsWrap.innerHTML = imgs
            .map(
              (src, idx) => `
              <button
                type="button"
                class="wm-plp-modal__thumb${idx === this.currentImageIndex ? ' is-active' : ''}"
                data-qv-thumb="${idx}"
                role="option"
                aria-selected="${idx === this.currentImageIndex ? 'true' : 'false'}"
                aria-label="View product image ${idx + 1} of ${count}"
              >
                <img src="${escapeHtml(src)}" alt="${escapeHtml(this.currentProduct.title)} gallery image ${idx + 1}" width="120" height="120" loading="eager">
              </button>
            `
            )
            .join('');
        }
      }

      if (dotsWrap) {
        if (count <= 1) {
          dotsWrap.hidden = true;
          dotsWrap.innerHTML = '';
        } else {
          dotsWrap.hidden = false;
          dotsWrap.innerHTML = imgs
            .map(
              (_, idx) => `
              <button
                type="button"
                class="wm-plp-modal__dot${idx === this.currentImageIndex ? ' is-active' : ''}"
                data-qv-dot="${idx}"
                role="tab"
                aria-selected="${idx === this.currentImageIndex ? 'true' : 'false'}"
                aria-label="Go to image ${idx + 1}"
              ></button>
            `
            )
            .join('');
        }
      }
    },

    setGalleryImage(index) {
      const count = this.images.length;
      if (count <= 1) return;
      this.currentImageIndex = ((index % count) + count) % count;
      const modal = this.modal;
      if (!modal) return;
      const qvImg = modal.querySelector('[data-qv-image]');
      const activeSrc = this.images[this.currentImageIndex] || '';
      if (qvImg && activeSrc) {
        if (qvImg.getAttribute('src') !== activeSrc) {
          qvImg.src = activeSrc;
        }
        qvImg.alt = `${this.currentProduct.title} - view ${this.currentImageIndex + 1}`;
      }
      const thumbsWrap = modal.querySelector('[data-qv-thumbs]');
      if (thumbsWrap) {
        const thumbs = Array.from(thumbsWrap.querySelectorAll('[data-qv-thumb]'));
        if (thumbs.length === count) {
          thumbs.forEach((btn, idx) => {
            const active = idx === this.currentImageIndex;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-selected', String(active));
            if (active && typeof btn.scrollIntoView === 'function') {
              btn.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
            }
          });
          return;
        }
      }
      this.renderGallery();
    },

    renderOptions() {
      const modal = this.modal;
      if (!modal) return;
      const optionsWrap = modal.querySelector('[data-qv-options]');
      if (!optionsWrap) return;

      // Filter out Default Title and any weight / kilogram options
      const validOptions = (this.options || []).filter((opt) => {
        if (!opt || !Array.isArray(opt.values) || opt.values.length === 0) return false;
        if (opt.values.length === 1 && String(opt.values[0]).toLowerCase() === 'default title') return false;
        if (String(opt.name || '').toLowerCase() === 'title' && opt.values.length <= 1) return false;
        if (this.isWeightOption(opt.name, opt.values)) return false;
        return true;
      });

      if (validOptions.length === 0) {
        optionsWrap.hidden = true;
        optionsWrap.innerHTML = '';
        return;
      }

      optionsWrap.hidden = false;
      optionsWrap.innerHTML = validOptions
        .map((opt) => {
          const optIdx = opt.position ? opt.position - 1 : 0;
          const currentVal = this.selectedOptions[optIdx] || opt.values[0];
          const buttonsHtml = opt.values
            .filter((val) => !this.isWeightOption('', [val]))
            .map((val) => {
              const isSelected = String(val) === String(currentVal);
              return `
                <button
                  type="button"
                  class="wm-plp-modal__option-btn${isSelected ? ' is-selected' : ''}"
                  data-qv-option-btn
                  data-option-index="${optIdx}"
                  data-option-value="${escapeHtml(val)}"
                  aria-pressed="${isSelected ? 'true' : 'false'}"
                >
                  ${escapeHtml(this.sanitizeWeightText(val))}
                </button>
              `;
            })
            .join('');

          if (!buttonsHtml.trim()) return '';
          return `
            <div class="wm-plp-modal__option-group">
              <span class="wm-plp-modal__option-label">${escapeHtml(this.sanitizeWeightText(opt.name))}: <strong>${escapeHtml(this.sanitizeWeightText(currentVal))}</strong></span>
              <div class="wm-plp-modal__option-values">
                ${buttonsHtml}
              </div>
            </div>
          `;
        })
        .join('');

      if (!optionsWrap.innerHTML.trim()) {
        optionsWrap.hidden = true;
      }
    },

    selectOption(optIndex, optValue) {
      this.selectedOptions[optIndex] = optValue;
      if (Array.isArray(this.variants) && this.variants.length > 0) {
        const matched = this.variants.find((v) =>
          Array.isArray(v.options) &&
          this.selectedOptions.every((sel, idx) => !sel || String(v.options[idx]) === String(sel))
        );
        if (matched) {
          this.selectedVariantId = String(matched.id);
          this.isAvailable = true;
          const pVal = Math.round((Number(matched.price) || 0) / 100);
          const cVal = Math.round((Number(matched.compare_at_price) || 0) / 100);
          if (pVal > 0) {
            this.currentProduct.priceVal = pVal;
            this.currentProduct.compareVal = cVal > pVal ? cVal : 0;
          }
          if (matched.sku) {
            this.currentProduct.sku = this.deriveSku(this.currentProduct.title, matched.id, matched.sku);
          }
          if (matched.featured_image && matched.featured_image.src) {
            const vImg = matched.featured_image.src.startsWith('//')
              ? 'https:' + matched.featured_image.src
              : matched.featured_image.src;
            const existingIdx = this.images.indexOf(vImg);
            if (existingIdx !== -1) {
              this.currentImageIndex = existingIdx;
            } else {
              this.images.unshift(vImg);
              this.currentImageIndex = 0;
            }
          }
          this.syncDetailsUI();
          this.renderGallery();
        }
      }
      this.renderOptions();
    },

    setQuantity(qty) {
      const modal = this.modal;
      if (!modal) return;
      const validQty = Math.max(1, Math.min(99, parseInt(qty, 10) || 1));
      const input = modal.querySelector('[data-qv-qty-input]');
      const decBtn = modal.querySelector('[data-qv-qty-dec]');
      if (input) input.value = String(validQty);
      if (decBtn) decBtn.disabled = validQty <= 1;
    },

    getQuantity() {
      const input = this.modal?.querySelector('[data-qv-qty-input]');
      return Math.max(1, Math.min(99, parseInt(input?.value || '1', 10) || 1));
    },

    showFeedback(message, type = 'success') {
      const feedbackEl = this.modal?.querySelector('[data-qv-feedback]');
      if (!feedbackEl) return;
      if (!message) {
        feedbackEl.hidden = true;
        feedbackEl.textContent = '';
        feedbackEl.className = 'wm-plp-modal__feedback';
        return;
      }
      feedbackEl.textContent = message;
      feedbackEl.className = `wm-plp-modal__feedback ${type === 'error' ? 'is-error' : 'is-success'}`;
      feedbackEl.hidden = false;
    },

    syncDetailsUI() {
      const modal = this.modal;
      if (!modal) return;

      const p = this.currentProduct;
      const qvTitle = modal.querySelector('[data-qv-title]');
      const qvTitleLink = modal.querySelector('[data-qv-title-link]');
      const qvImageLink = modal.querySelector('[data-qv-image-link]');
      const qvCategory = modal.querySelector('[data-qv-category]');
      const qvSkuWrap = modal.querySelector('[data-qv-sku-wrap]');
      const qvSku = modal.querySelector('[data-qv-sku]');
      const qvRatingWrap = modal.querySelector('[data-qv-rating-wrap]');
      const qvRating = modal.querySelector('[data-qv-rating]');
      const qvReviews = modal.querySelector('[data-qv-reviews]');
      const qvPrice = modal.querySelector('[data-qv-price]');
      const qvCompare = modal.querySelector('[data-qv-compare]');
      const qvBadge = modal.querySelector('[data-qv-badge]');
      const qvDesc = modal.querySelector('[data-qv-desc]');
      const qvFullLink = modal.querySelector('[data-qv-full-link]');
      const qvAllLinks = modal.querySelectorAll('[data-qv-full-link], [data-qv-title-link], [data-qv-image-link], [data-qv-link]');
      const qvAtcBtn = modal.querySelector('[data-qv-atc]');
      const qvAtcLabel = modal.querySelector('[data-qv-atc-label]');
      const qvBuyBtn = modal.querySelector('[data-qv-buy-now]');
      const qvBuyLabel = modal.querySelector('[data-qv-buy-label]');
      const qvProxy = modal.querySelector('[data-qv-card-proxy]');

      const cleanTitle = this.sanitizeWeightText(p.title) || 'Pet Care Essential';
      const cleanDesc = this.sanitizeWeightText(p.desc) || 'Crafted with pet-safe, vet-approved materials for daily comfort and care.';
      const priceValNum = Math.round(Number(p.priceVal) || 0);
      const compValNum =
        Number(p.compareVal) > priceValNum ? Math.round(Number(p.compareVal)) : 0;
      const priceStr = `₹${priceValNum.toLocaleString('en-IN')}`;
      const hasDiscount = compValNum > priceValNum && compValNum > 0;
      const compareStr = hasDiscount ? `₹${compValNum.toLocaleString('en-IN')}` : '';
      const discountPct = hasDiscount ? Math.round(((compValNum - priceValNum) / compValNum) * 100) : 0;

      const targetUrl = p.url || '/collections/all';
      if (qvTitle) qvTitle.textContent = cleanTitle;
      if (qvTitleLink) qvTitleLink.href = targetUrl;
      if (qvImageLink) qvImageLink.href = targetUrl;
      if (qvAllLinks && qvAllLinks.length) {
        qvAllLinks.forEach((linkEl) => {
          linkEl.href = targetUrl;
        });
      }

      if (qvCategory) {
        qvCategory.textContent = p.category || 'GROOMING';
        qvCategory.hidden = !p.category;
      }

      if (qvSku && qvSkuWrap) {
        qvSku.textContent = p.sku || 'WM-001';
        qvSkuWrap.hidden = !p.sku;
      }

      if (qvRatingWrap) {
        if (p.rating && Number(p.rating) > 0 && p.reviews && Number(p.reviews) > 0) {
          if (qvRating) qvRating.textContent = String(p.rating);
          if (qvReviews) qvReviews.textContent = `(${p.reviews} reviews)`;
          qvRatingWrap.hidden = false;
        } else {
          qvRatingWrap.hidden = true;
        }
      }

      if (qvPrice) qvPrice.textContent = priceStr;

      if (qvCompare) {
        if (hasDiscount && compareStr) {
          qvCompare.textContent = compareStr;
          qvCompare.hidden = false;
        } else {
          qvCompare.textContent = '';
          qvCompare.hidden = true;
        }
      }

      if (qvBadge) {
        qvBadge.textContent = '';
        qvBadge.hidden = true;
      }

      if (qvDesc) qvDesc.textContent = cleanDesc;

      if (qvFullLink) {
        qvFullLink.href = p.url || '/collections/all';
        qvFullLink.hidden = false;
      }

      if (qvAtcBtn) {
        qvAtcBtn.disabled = !this.isAvailable;
        if (qvAtcLabel) {
          qvAtcLabel.textContent = this.isAvailable ? 'Add to Cart' : 'Out of stock';
        }
      }

      if (qvBuyBtn) {
        qvBuyBtn.disabled = !this.isAvailable;
        if (qvBuyLabel) {
          qvBuyLabel.textContent = this.isAvailable ? 'Buy it now' : 'Unavailable';
        }
      }

      if (qvProxy) {
        qvProxy.setAttribute('data-product-id', this.selectedVariantId);
        qvProxy.setAttribute('data-product-name', cleanTitle);
        qvProxy.setAttribute('data-product-price', priceStr);
        qvProxy.setAttribute('data-product-compare-price', compareStr);
        qvProxy.setAttribute('data-product-image', this.images[0] || p.image || '');
        qvProxy.setAttribute('data-product-url', p.url || '/collections/all');
      }

      this.syncCartStepper();
    },

    getMaxVariantQty(variantId) {
      window.WagmartMaxStock = window.WagmartMaxStock || {};
      if (!window._wagmartStockMapLoaded) {
        const mapEl = document.getElementById('wm-global-stock-map') || document.getElementById('cart-drawer-stock-map') || document.getElementById('wm-qv-stock-map');
        if (mapEl) {
          try {
            Object.assign(window.WagmartMaxStock, JSON.parse(mapEl.textContent || '{}'));
            window._wagmartStockMapLoaded = true;
          } catch (e) {}
        }
      }
      const key = String(variantId || this.selectedVariantId || (this.currentProduct && this.currentProduct.id) || '');
      if (key && typeof window.WagmartMaxStock[key] === 'number') {
        return Math.max(0, window.WagmartMaxStock[key]);
      }
      const prodKey = String((this.currentProduct && this.currentProduct.id) || '');
      if (prodKey && typeof window.WagmartMaxStock[prodKey] === 'number') {
        return Math.max(0, window.WagmartMaxStock[prodKey]);
      }
      if (this.activeCard) {
        const cardStock = parseInt(
          this.activeCard.getAttribute('data-max-qty') || this.activeCard.getAttribute('data-stock') || '',
          10
        );
        if (!isNaN(cardStock) && cardStock >= 0) {
          return cardStock;
        }
      }
      return 99;
    },

    showAtcStepper(qty) {
      const modal = this.modal;
      if (!modal) return;
      const atcBtn = modal.querySelector('[data-qv-atc]');
      const atcStepper = modal.querySelector('[data-qv-atc-stepper]');
      const atcQtyVal = modal.querySelector('[data-qv-atc-qty]');
      const plusBtn = modal.querySelector('[data-qv-atc-delta="1"]');
      const minusBtn = modal.querySelector('[data-qv-atc-delta="-1"]');
      const qtyInput = modal.querySelector('[data-qv-qty-input]');
      const maxQty = this.getMaxVariantQty();
      const clamped = maxQty > 0 ? Math.max(0, Math.min(maxQty, parseInt(qty, 10) || 0)) : 0;
      const isAtMax = clamped >= maxQty;

      if (plusBtn) {
        plusBtn.disabled = isAtMax;
        plusBtn.setAttribute('aria-disabled', String(isAtMax));
      }
      if (minusBtn) {
        minusBtn.disabled = false;
      }

      if (atcBtn && atcStepper) {
        if (clamped > 0) {
          atcBtn.hidden = true;
          atcStepper.hidden = false;
          if (atcQtyVal) atcQtyVal.textContent = String(clamped);
          if (qtyInput) qtyInput.value = String(clamped);
        } else {
          atcStepper.hidden = true;
          atcBtn.hidden = false;
          atcBtn.disabled = !this.isAvailable || maxQty <= 0;
          if (qtyInput) qtyInput.value = '1';
        }
      }
    },

    syncCartStepper() {
      const variantId = String(this.selectedVariantId || (this.currentProduct && this.currentProduct.id) || '');
      const items = (WagmartState.cart && Array.isArray(WagmartState.cart.items)) ? WagmartState.cart.items : [];
      const item = items.find(
        (i) => String(i.id) === variantId || String(i.variant_id) === variantId || String(i.key) === variantId
      );
      const count = item ? Number(item.quantity) || 0 : 0;
      this.showAtcStepper(count);
    },

    changeStepperQty(delta) {
      const modal = this.modal;
      if (!modal) return;
      const atcQtyVal = modal.querySelector('[data-qv-atc-qty]');
      const plusBtn = modal.querySelector('[data-qv-atc-delta="1"]');
      const currentQty = parseInt(atcQtyVal?.textContent?.trim() || '1', 10) || 1;
      const variantId = String(this.selectedVariantId || (this.currentProduct && this.currentProduct.id) || '');
      const maxQty = this.getMaxVariantQty(variantId);

      if (delta > 0 && currentQty >= maxQty) {
        if (plusBtn) {
          plusBtn.disabled = true;
          plusBtn.setAttribute('aria-disabled', 'true');
        }
        return;
      }

      const newQty = Math.max(0, Math.min(maxQty, currentQty + delta));
      this.showAtcStepper(newQty);
      if (variantId) {
        Cart.updateItem(variantId, newQty);
      }
    },

    initSwipeAndKeyboard() {
      if (this._boundSwipe) return;
      const modal = this.modal;
      if (!modal) return;
      this._boundSwipe = true;

      // Touch swipe on gallery stage
      const stage = modal.querySelector('[data-qv-stage]');
      if (stage) {
        let startX = null;
        stage.addEventListener(
          'touchstart',
          (e) => {
            if (e.touches && e.touches.length === 1) {
              startX = e.touches[0].clientX;
            }
          },
          { passive: true }
        );
        stage.addEventListener(
          'touchend',
          (e) => {
            if (startX === null || !e.changedTouches || !e.changedTouches.length) return;
            const diffX = e.changedTouches[0].clientX - startX;
            if (Math.abs(diffX) > 40) {
              if (diffX < 0) this.setGalleryImage(this.currentImageIndex + 1);
              else this.setGalleryImage(this.currentImageIndex - 1);
            }
            startX = null;
          },
          { passive: true }
        );
      }

      // Direct input change for quantity
      const qtyInput = modal.querySelector('[data-qv-qty-input]');
      if (qtyInput) {
        qtyInput.addEventListener('change', () => {
          this.setQuantity(qtyInput.value);
        });
        qtyInput.addEventListener('input', () => {
          if (qtyInput.value !== '' && Number(qtyInput.value) < 1) {
            this.setQuantity(1);
          }
        });
      }

      // Focus trap inside modal while open
      modal.addEventListener('keydown', (e) => {
        if (modal.hidden) return;
        if (e.key === 'ArrowLeft' && document.activeElement?.closest('[data-qv-stage], [data-qv-thumbs], [data-qv-dots]')) {
          e.preventDefault();
          this.setGalleryImage(this.currentImageIndex - 1);
          return;
        }
        if (e.key === 'ArrowRight' && document.activeElement?.closest('[data-qv-stage], [data-qv-thumbs], [data-qv-dots]')) {
          e.preventDefault();
          this.setGalleryImage(this.currentImageIndex + 1);
          return;
        }
        if (e.key !== 'Tab') return;
        const focusables = Array.from(
          modal.querySelectorAll(
            'a[href]:not([tabindex="-1"]), button:not(:disabled):not([hidden]), input:not(:disabled):not([hidden]), select:not(:disabled):not([hidden]), textarea:not(:disabled):not([hidden]), [tabindex]:not([tabindex="-1"])'
          )
        ).filter((el) => el.offsetParent !== null && !el.closest('[hidden]'));
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      });
    },

    async open(cardOrHandle, triggerEl = null) {
      const modal = this.modal;
      if (!modal) return;

      if (this._closeTimer) {
        clearTimeout(this._closeTimer);
        this._closeTimer = null;
      }

      this.initSwipeAndKeyboard();
      this.lastTrigger = triggerEl || document.activeElement;

      // Close open desktop header panels and search overlay so Quick View opens cleanly in front
      document.dispatchEvent(new CustomEvent('wagmart:overlay-open', { detail: { id: 'quick-view' } }));
      document.querySelectorAll('.wm-panel.is-open').forEach((p) => p.classList.remove('is-open'));
      document.querySelectorAll('.wm-header').forEach((h) => h.classList.remove('is-panel-open'));
      document.querySelectorAll('[data-search], #WmSearch, #search-modal').forEach((s) => {
        s.classList.remove('is-open');
        s.setAttribute('aria-hidden', 'true');
      });
      document.querySelectorAll('[data-search-open]').forEach((b) => b.setAttribute('aria-expanded', 'false'));

      let title = '';
      let category = '';
      let img = '';
      let extraImages = '';
      let desc = '';
      let url = '/collections/all';
      let prodId = '47698787172524';
      let handle = '';
      let rawSku = '';
      let priceVal = 330;
      let compareVal = 0;
      let rating = '';
      let reviews = '';
      let available = true;

      let card = null;
      if (typeof cardOrHandle === 'string') {
        handle = cardOrHandle;
        card = document.querySelector(
          `[data-product-card][data-product-id="${cardOrHandle}"], [data-product-card][data-handle="${cardOrHandle}"]`
        );
      } else if (cardOrHandle && cardOrHandle.nodeType) {
        card = cardOrHandle.closest('[data-product-card]') || cardOrHandle.closest('.wm-card') || cardOrHandle;
      }

      if (card && (card.getAttribute('data-title') || card.getAttribute('data-product-name'))) {
        this.activeCard = card;
        prodId = card.getAttribute('data-product-id') || '47698787172524';
        handle = card.getAttribute('data-handle') || '';
        rawSku = card.getAttribute('data-sku') || '';
        title = card.getAttribute('data-title') || card.getAttribute('data-product-name') || 'Pet Care Essential';
        const rawCat = card.getAttribute('data-category') || card.getAttribute('data-product-category') || 'GROOMING';
        category = (rawCat.split(',')[0] || 'GROOMING').trim().toUpperCase();
        const rawPriceStr = card.getAttribute('data-price') || card.getAttribute('data-product-price') || '330';
        const rawCompareStr =
          card.getAttribute('data-compare-price') ||
          card.getAttribute('data-product-compare-price') ||
          card.getAttribute('data-product-original-price') ||
          '0';
        priceVal = parseFloat(String(rawPriceStr).replace(/[^0-9.]/g, '')) || 330;
        compareVal = parseFloat(String(rawCompareStr).replace(/[^0-9.]/g, '')) || 0;
        img = card.getAttribute('data-image') || card.getAttribute('data-product-image') || '';
        extraImages = card.getAttribute('data-images') || '';
        desc =
          card.getAttribute('data-desc') ||
          card.getAttribute('data-product-desc') ||
          card.querySelector('.wm-plp-card__list-desc, .wm-plp-card__desc')?.textContent?.trim() ||
          'Crafted with pet-safe, vet-approved materials for daily comfort and care.';
        url =
          card.getAttribute('data-url') ||
          card.getAttribute('data-product-url') ||
          card.querySelector('a[href*="/products/"]')?.getAttribute('href') ||
          (handle ? `/products/${handle}` : '/collections/all');
        rating = card.getAttribute('data-rating') || '';
        reviews = card.getAttribute('data-reviews') || '';

        available = true;

        if (!handle && url && url.includes('/products/')) {
          const m = url.split('/products/')[1];
          if (m) handle = m.split(/[?#]/)[0];
        }
      } else {
        handle =
          typeof cardOrHandle === 'string'
            ? cardOrHandle
            : cardOrHandle?.getAttribute('data-quick-view') || 'pet-grooming-glove';
        if (handle) {
          url = `/products/${handle}`;
        }
      }

      this.selectedVariantId = String(prodId);
      this.isAvailable = available;
      this.variants = [];
      this.options = [];
      this.selectedOptions = [];
      this.currentProduct = {
        id: String(prodId),
        title: this.sanitizeWeightText(title || 'Pet Grooming Glove'),
        category: category || 'GROOMING',
        sku: this.deriveSku(title, prodId, rawSku),
        priceVal,
        compareVal: compareVal > priceVal ? compareVal : 0,
        image: img,
        url,
        desc: this.sanitizeWeightText(desc),
        rating,
        reviews,
      };

      this.images = this.buildGalleryImages(img, card, extraImages);
      this.currentImageIndex = 0;

      // Reset quantity to 1 and clear old status messages
      this.setQuantity(1);
      this.showFeedback('');
      this.syncDetailsUI();
      this.renderGallery();
      this.renderOptions();

      // Reset scroll position inside drawer
      const scrollContainer = modal.querySelector('[data-qv-scroll-container]');
      if (scrollContainer) scrollContainer.scrollTop = 0;

      // Open Drawer with Smooth Animation
      modal.hidden = false;
      modal.classList.remove('hidden', 'is-closing');
      document.body.style.overflow = 'hidden';

      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          modal.classList.add('is-open');
        });
      });

      const closeBtn = modal.querySelector('[data-qv-close], [data-close-quick-view]');
      if (closeBtn) {
        setTimeout(() => closeBtn.focus({ preventScroll: true }), 50);
      }

      // If a Shopify handle is available, asynchronously enrich with live /products/<handle>.js data
      const reqId = (this._openReqId || 0) + 1;
      this._openReqId = reqId;
      if (handle && !url.endsWith('.html')) {
        try {
          const root = (window.Shopify && window.Shopify.routes && window.Shopify.routes.root) || '/';
          const res = await fetch(`${root}products/${encodeURIComponent(handle)}.js`, {
            headers: { Accept: 'application/json' },
          });
          if (res.ok && this._openReqId === reqId) {
            const p = await res.json();
            if (this._openReqId !== reqId) return;
            const firstAvail = (p.variants || []).find((v) => v.available) || (p.variants && p.variants[0]);
            if (firstAvail) {
              this.selectedVariantId = String(firstAvail.id);
              this.isAvailable = true;
              this.selectedOptions = Array.isArray(firstAvail.options) ? [...firstAvail.options] : [];
              this.currentProduct.priceVal = Math.round((Number(firstAvail.price) || Number(p.price) || 0) / 100);
              const rawComp = Number(firstAvail.compare_at_price) || Number(p.compare_at_price) || 0;
              const compInr = Math.round(rawComp / 100);
              this.currentProduct.compareVal =
                compInr > this.currentProduct.priceVal
                  ? compInr
                  : 0;
              if (firstAvail.sku) {
                this.currentProduct.sku = this.deriveSku(p.title, firstAvail.id, firstAvail.sku);
              }
            }
            if (p.title) this.currentProduct.title = this.sanitizeWeightText(p.title);
            if (p.type && p.type !== 'My Store 2' && p.type !== 'My Store') {
              this.currentProduct.category = String(p.type).toUpperCase();
            }
            if (p.description) {
              const rawDesc = new DOMParser()
                .parseFromString(p.description, 'text/html')
                .body.textContent.trim();
              if (rawDesc) {
                this.currentProduct.desc = this.sanitizeWeightText(rawDesc);
              }
            }
            if (p.url) this.currentProduct.url = p.url;
            let galleryChanged = false;
            if (Array.isArray(p.images) && p.images.length > 0) {
              const liveImgs = p.images.map((u) => this.toSizedImageUrl(u, 800));
              const nextImages = this.buildGalleryImages(liveImgs[0], null, liveImgs);
              const prevKeys = (this.images || []).map((u) => this.normalizeImageKey(u)).join('|');
              const nextKeys = nextImages.map((u) => this.normalizeImageKey(u)).join('|');
              if (prevKeys !== nextKeys) {
                this.images = nextImages;
                galleryChanged = true;
              }
            }
            this.variants = Array.isArray(p.variants) ? p.variants : [];
            this.options = Array.isArray(p.options)
              ? p.options.map((o, idx) =>
                  typeof o === 'string'
                    ? {
                        name: o,
                        position: idx + 1,
                        values: Array.from(new Set(this.variants.map((v) => v.options && v.options[idx]).filter(Boolean))),
                      }
                    : o
                )
              : [];

            this.syncDetailsUI();
            if (galleryChanged) {
              this.renderGallery();
            }
            this.renderOptions();
          }
        } catch (err) {
          // Offline or static preview environment: card data is already rendered
        }
      }
    },

    async addToCart() {
      if (this._isSubmitting) return;
      if (!this.isAvailable) {
        this.showFeedback('This product variant is currently out of stock.', 'error');
        return;
      }

      const modal = this.modal;
      if (!modal) return;

      const atcBtn = modal.querySelector('[data-qv-atc]');
      const variantId = this.selectedVariantId || (this.currentProduct && this.currentProduct.id);
      const p = this.currentProduct || {};
      if (!variantId) return;

      this._isSubmitting = true;
      this.showFeedback('');

      // Immediately switch to PDP-style [- 1 +] stepper on Add to Cart click
      this.showAtcStepper(1);

      try {
        await Cart.add(variantId, 1, false, {
          name: p.title,
          title: p.title,
          price: Math.round((p.priceVal || 0) * 100),
          compare_at_price: p.compareVal > p.priceVal ? Math.round(p.compareVal * 100) : Math.round((p.priceVal || 0) * 100),
          image: this.images[0] || p.image || '',
          url: p.url || '/collections/all',
        });

        this.showFeedback('');
        await this.syncCartStepper();
      } catch (err) {
        this.showAtcStepper(0);
        this.showFeedback('Could not add item to cart. Please try again.', 'error');
      } finally {
        this._isSubmitting = false;
        if (atcBtn) {
          atcBtn.disabled = !this.isAvailable;
          atcBtn.removeAttribute('aria-busy');
        }
      }
    },

    async buyNow() {
      if (this._isSubmitting) return;
      if (!this.isAvailable) {
        this.showFeedback('This product variant is currently out of stock.', 'error');
        return;
      }

      const modal = this.modal;
      if (!modal) return;

      const buyBtn = modal.querySelector('[data-qv-buy-now]');
      const buySpinner = modal.querySelector('[data-qv-buy-spinner]');
      const buyLabel = modal.querySelector('[data-qv-buy-label]');

      const qty = this.getQuantity();
      const variantId = this.selectedVariantId || this.currentProduct.id;
      const p = this.currentProduct;

      this._isSubmitting = true;
      this.showFeedback('');

      if (buyBtn) {
        buyBtn.disabled = true;
        buyBtn.setAttribute('aria-busy', 'true');
      }
      if (buySpinner) buySpinner.hidden = false;
      if (buyLabel) buyLabel.textContent = 'Redirecting to checkout...';

      try {
        await Cart.add(variantId, qty, false, {
          name: p.title,
          title: p.title,
          price: Math.round(p.priceVal * 100),
          compare_at_price: p.compareVal > p.priceVal ? Math.round(p.compareVal * 100) : Math.round(p.priceVal * 100),
          image: this.images[0] || p.image || '',
          url: p.url || '/collections/all',
        });

        const isNumericShopifyVariant = !isNaN(Number(variantId)) && Number(variantId) > 0;
        const isStaticPreview = window.location.pathname.endsWith('.html') || window.location.protocol === 'file:';

        if (!isStaticPreview && isNumericShopifyVariant) {
          window.location.href = `/cart/${encodeURIComponent(variantId)}:${encodeURIComponent(qty)}`;
        } else if (!isStaticPreview) {
          window.location.href = '/checkout';
        } else {
          window.location.href = './cart_preview.html';
        }
      } catch (err) {
        this.showFeedback('Unable to start checkout. Please try again.', 'error');
        this._isSubmitting = false;
        if (buyBtn) {
          buyBtn.disabled = false;
          buyBtn.removeAttribute('aria-busy');
        }
        if (buySpinner) buySpinner.hidden = true;
        if (buyLabel) buyLabel.textContent = 'Buy it now';
      }
    },

    close(opts = {}) {
      const modal = this.modal;
      if (!modal || modal.hidden) return;

      modal.classList.remove('is-open');
      modal.classList.add('is-closing');

      const prefersReducedMotion =
        window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const delay = prefersReducedMotion ? 0 : 250;

      if (this._closeTimer) clearTimeout(this._closeTimer);
      this._closeTimer = setTimeout(() => {
        modal.hidden = true;
        modal.classList.add('hidden');
        modal.classList.remove('is-closing');
        const cartDrawerOpen = document.getElementById('cart-drawer')?.classList.contains('is-open');
        if (!opts.keepScrollLock && !cartDrawerOpen) {
          document.body.style.overflow = '';
          document.documentElement.classList.remove('wm-scroll-lock');
        }
        this._closeTimer = null;

        if (
          !opts.keepScrollLock &&
          !cartDrawerOpen &&
          this.lastTrigger &&
          typeof this.lastTrigger.focus === 'function' &&
          document.body.contains(this.lastTrigger) && !this.lastTrigger.closest('[data-search][aria-hidden="true"]')
        ) {
          this.lastTrigger.focus({ preventScroll: true });
        }
        this.lastTrigger = null;
      }, delay);
    },
  };

  window.WagmartQuickView = QuickView;

  // =========================================================================
  // 5. REEL MODAL (YOUTUBE EMBED)
  // =========================================================================
  const ReelModal = {
    extractId(raw) {
      if (!raw) return '';
      const str = raw.trim();
      if (/^[a-zA-Z0-9_-]{11}$/.test(str)) return str;
      const match = str.match(/(?:youtu\.be\/|youtube\.com\/(?:embed\/|v\/|watch\?v=|shorts\/|live\/))([a-zA-Z0-9_-]{11})/);
      return match ? match[1] : str;
    },

    open(youtubeId, title, tag, story) {
      const modal = document.getElementById('reel-modal');
      if (!modal) return;

      const iframe = modal.querySelector('iframe');
      const titleEl = modal.querySelector('[data-reel-title]');
      const tagEl = modal.querySelector('[data-reel-tag]');
      const storyEl = modal.querySelector('[data-reel-story]');

      const cleanId = this.extractId(youtubeId);

      if (iframe && cleanId) {
        iframe.src = `https://www.youtube.com/embed/${cleanId}?autoplay=1&rel=0&modestbranding=1&playsinline=1`;
      }
      if (titleEl) titleEl.textContent = title || '';
      if (tagEl) tagEl.textContent = tag || '';
      if (storyEl) storyEl.textContent = story || '';

      modal.classList.remove('hidden');
      document.body.classList.add('overflow-hidden');
    },

    close() {
      const modal = document.getElementById('reel-modal');
      if (modal) {
        const iframe = modal.querySelector('iframe');
        if (iframe) iframe.src = '';
        modal.classList.add('hidden');
        document.body.classList.remove('overflow-hidden');
      }
    },
  };

  // =========================================================================
  // 6. HERO BANNER CAROUSEL
  // =========================================================================
  function initHeroBanner() {
    const heroSection = document.getElementById('hero');
    if (!heroSection) return;

    const slides = Array.from(heroSection.querySelectorAll('[data-hero-slide]'));
    const dots = Array.from(heroSection.querySelectorAll('[data-hero-dot]'));
    const prevBtn = heroSection.querySelector('[data-hero-prev]');
    const nextBtn = heroSection.querySelector('[data-hero-next]');

    if (slides.length <= 1) return;

    let currentSlide = 0;
    let isPaused = false;
    let autoInterval = null;
    let touchStartX = null;
    let touchStartY = null;

    function showSlide(index) {
      currentSlide = (index + slides.length) % slides.length;
      slides.forEach((slide, i) => {
        if (i === currentSlide) {
          slide.classList.add('is-active', 'opacity-100', 'z-10');
          slide.classList.remove('opacity-0', '-z-10', 'pointer-events-none');
          slide.setAttribute('aria-hidden', 'false');
        } else {
          slide.classList.remove('is-active', 'opacity-100', 'z-10');
          slide.classList.add('opacity-0', 'pointer-events-none');
          slide.setAttribute('aria-hidden', 'true');
        }
      });

      dots.forEach((dot, i) => {
        if (i === currentSlide) {
          dot.classList.add('w-5', 'sm:w-6', 'bg-black', 'shadow-xs');
          dot.classList.remove('w-2', 'sm:w-2', 'bg-black/25');
          dot.setAttribute('aria-current', 'true');
        } else {
          dot.classList.remove('w-5', 'sm:w-6', 'bg-black', 'shadow-xs');
          dot.classList.add('w-2', 'sm:w-2', 'bg-black/25');
          dot.removeAttribute('aria-current');
        }
      });
    }

    function startAuto() {
      stopAuto();
      autoInterval = setInterval(() => {
        if (!isPaused && !document.hidden) showSlide(currentSlide + 1);
      }, 3000);
    }

    function stopAuto() {
      if (autoInterval) {
        clearInterval(autoInterval);
        autoInterval = null;
      }
    }

    if (prevBtn) {
      prevBtn.addEventListener('click', () => {
        showSlide(currentSlide - 1);
        startAuto();
      });
    }

    if (nextBtn) {
      nextBtn.addEventListener('click', () => {
        showSlide(currentSlide + 1);
        startAuto();
      });
    }

    dots.forEach((dot, idx) => {
      dot.addEventListener('click', () => {
        showSlide(idx);
        startAuto();
      });
    });

    heroSection.addEventListener('mouseenter', () => (isPaused = true));
    heroSection.addEventListener('mouseleave', () => (isPaused = false));

    // Smooth Touch Swipe (ignores vertical page scroll)
    heroSection.addEventListener(
      'touchstart',
      (e) => {
        touchStartX = e.touches[0].clientX;
        touchStartY = e.touches[0].clientY;
        isPaused = true;
      },
      { passive: true }
    );

    heroSection.addEventListener(
      'touchend',
      (e) => {
        isPaused = false;
        if (touchStartX === null || touchStartY === null) return;
        const deltaX = e.changedTouches[0].clientX - touchStartX;
        const deltaY = e.changedTouches[0].clientY - touchStartY;
        if (Math.abs(deltaX) > 40 && Math.abs(deltaX) > Math.abs(deltaY)) {
          if (deltaX > 0) {
            showSlide(currentSlide - 1);
          } else {
            showSlide(currentSlide + 1);
          }
          startAuto();
        }
        touchStartX = null;
        touchStartY = null;
      },
      { passive: true }
    );

    heroSection.addEventListener(
      'touchcancel',
      () => {
        isPaused = false;
        touchStartX = null;
        touchStartY = null;
      },
      { passive: true }
    );

    // Initialize first slide state cleanly before starting 3s autoplay
    showSlide(0);
    startAuto();
  }

  // =========================================================================
  // 7. BEST SELLERS CAROUSEL & CATEGORY FILTERS
  // =========================================================================
  function initBestSellers() {
    const shopSection = document.getElementById('shop');
    if (!shopSection) return;

    const scrollContainer = shopSection.querySelector('[data-products-scroll]');
    const prevBtn = shopSection.querySelector('[data-scroll-prev]');
    const nextBtn = shopSection.querySelector('[data-scroll-next]');
    const dotsContainer = shopSection.querySelector('[data-products-dots]');
    const filterPills = Array.from(shopSection.querySelectorAll('[data-filter-tab]'));

    if (!scrollContainer) return;

    function getVisibleCards() {
      return Array.from(scrollContainer.querySelectorAll('[data-product-card]:not(.hidden):not([hidden])'))
        .filter((c) => c.style.display !== 'none');
    }

    function getCardTargetLeft(idx, cards) {
      if (idx === 0) return 0;
      const isMobile = window.innerWidth < 768;
      if (isMobile) {
        // On mobile, keep 16px left padding so second and subsequent cards have 16px padding on left
        return Math.max(0, cards[idx].offsetLeft - 16);
      }
      return cards[idx].offsetLeft;
    }

    function getCurrentIndex() {
      const cards = getVisibleCards();
      if (cards.length === 0) return 0;
      const currentScroll = scrollContainer.scrollLeft;
      let closestIdx = 0;
      let minDiff = Infinity;
      cards.forEach((c, idx) => {
        const target = getCardTargetLeft(idx, cards);
        const diff = Math.abs(target - currentScroll);
        if (diff < minDiff) {
          minDiff = diff;
          closestIdx = idx;
        }
      });
      return closestIdx;
    }

    function updateArrowStates() {
      if (!scrollContainer) return;
      const scrollLeft = Math.round(scrollContainer.scrollLeft);
      const maxScroll = Math.max(0, scrollContainer.scrollWidth - scrollContainer.clientWidth);

      const isAtStart = scrollLeft <= 4;
      const isAtEnd = scrollLeft >= maxScroll - 4 || maxScroll <= 4;

      if (prevBtn) {
        prevBtn.disabled = isAtStart;
        prevBtn.setAttribute('aria-disabled', isAtStart ? 'true' : 'false');
        if (isAtStart) {
          prevBtn.classList.add('is-disabled');
        } else {
          prevBtn.classList.remove('is-disabled');
        }
        if (maxScroll <= 4) {
          prevBtn.style.setProperty('opacity', '0', 'important');
          prevBtn.style.setProperty('pointer-events', 'none', 'important');
        } else {
          prevBtn.style.removeProperty('opacity');
          prevBtn.style.removeProperty('pointer-events');
        }
      }

      if (nextBtn) {
        nextBtn.disabled = isAtEnd;
        nextBtn.setAttribute('aria-disabled', isAtEnd ? 'true' : 'false');
        if (isAtEnd) {
          nextBtn.classList.add('is-disabled');
        } else {
          nextBtn.classList.remove('is-disabled');
        }
        if (maxScroll <= 4) {
          nextBtn.style.setProperty('opacity', '0', 'important');
          nextBtn.style.setProperty('pointer-events', 'none', 'important');
        } else {
          nextBtn.style.removeProperty('opacity');
          nextBtn.style.removeProperty('pointer-events');
        }
      }
    }

    if (prevBtn) {
      prevBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        e.preventDefault();
        const cards = getVisibleCards();
        if (cards.length === 0) return;
        if (scrollContainer.scrollLeft <= 4) return;
        const currentIdx = getCurrentIndex();
        const targetIdx = Math.max(0, currentIdx - 1);
        const targetLeft = getCardTargetLeft(targetIdx, cards);
        scrollContainer.scrollTo({ left: targetLeft, behavior: 'smooth' });
      });
    }

    if (nextBtn) {
      nextBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        e.preventDefault();
        const cards = getVisibleCards();
        if (cards.length === 0) return;
        const maxScroll = Math.max(0, scrollContainer.scrollWidth - scrollContainer.clientWidth);
        if (scrollContainer.scrollLeft >= maxScroll - 4) return;
        const currentIdx = getCurrentIndex();
        const targetIdx = Math.min(cards.length - 1, currentIdx + 1);
        const targetLeft = targetIdx === cards.length - 1 ? maxScroll : Math.min(maxScroll, getCardTargetLeft(targetIdx, cards));
        scrollContainer.scrollTo({ left: targetLeft, behavior: 'smooth' });
      });
    }

    // Clickable Pagination Dots Manager
    function updateDots() {
      if (!dotsContainer) return;
      const allDots = Array.from(dotsContainer.querySelectorAll('.carousel-dot'));
      if (allDots.length === 0) return;

      const visibleCards = getVisibleCards();
      const currentScrollWidth = scrollContainer.scrollWidth;
      const currentContainerWidth = scrollContainer.clientWidth;
      const currentMax = Math.max(0, currentScrollWidth - currentContainerWidth);

      if (visibleCards.length <= 1 || currentMax <= 4) {
        dotsContainer.style.setProperty('display', 'none', 'important');
        return;
      } else {
        dotsContainer.style.removeProperty('display');
      }

      allDots.forEach((dot, idx) => {
        if (idx >= visibleCards.length) {
          dot.style.setProperty('display', 'none', 'important');
        } else {
          dot.style.removeProperty('display');
        }
      });

      const visibleDots = allDots.filter((d) => window.getComputedStyle(d).display !== 'none');
      const pageCount = visibleDots.length;
      if (pageCount <= 1) {
        dotsContainer.style.setProperty('display', 'none', 'important');
        return;
      }

      visibleDots.forEach((dot, idx) => {
        if (!dot._hasThemeClick) {
          dot._hasThemeClick = true;
          dot.addEventListener('click', () => {
            const max = Math.max(1, scrollContainer.scrollWidth - scrollContainer.clientWidth);
            const target = (max / (pageCount - 1)) * idx;
            scrollContainer.scrollTo({ left: target, behavior: 'smooth' });
          });
        }
      });

      const scrollFraction = currentMax > 0 ? scrollContainer.scrollLeft / currentMax : 0;
      const activeIdx = Math.min(pageCount - 1, Math.max(0, Math.round(scrollFraction * (pageCount - 1))));

      visibleDots.forEach((dot, idx) => {
        if (idx === activeIdx) {
          dot.classList.add('is-active');
          dot.setAttribute('aria-current', 'true');
        } else {
          dot.classList.remove('is-active');
          dot.removeAttribute('aria-current');
        }
      });
    }

    let ticking = false;
    scrollContainer.addEventListener('scroll', () => {
      if (!ticking) {
        window.requestAnimationFrame(() => {
          updateDots();
          updateArrowStates();
          ticking = false;
        });
        ticking = true;
      }
    }, { passive: true });

    updateArrowStates();

    // Dynamically calculate exact vertical center of product image box for arrows
    function updateArrowPosition() {
      const carouselWrap = shopSection.querySelector('.group\\/carousel') || (scrollContainer && scrollContainer.parentElement);
      const visibleCards = getVisibleCards();
      const firstImageBox = (visibleCards.length > 0 && visibleCards[0].querySelector('.wm-react-card__image-box')) || shopSection.querySelector('.wm-react-card__image-box');
      if (!carouselWrap || !firstImageBox) return;

      const carouselRect = carouselWrap.getBoundingClientRect();
      const imgRect = firstImageBox.getBoundingClientRect();
      if (imgRect.height > 0) {
        const centerY = (imgRect.top - carouselRect.top) + (imgRect.height / 2);
        const topPx = `${Math.round(centerY)}px`;
        carouselWrap.style.setProperty('--arrow-top', topPx);
        if (prevBtn) prevBtn.style.setProperty('top', topPx, 'important');
        if (nextBtn) nextBtn.style.setProperty('top', topPx, 'important');
      }
    }

    const cardImages = shopSection.querySelectorAll('[data-product-card] img');
    cardImages.forEach((img) => {
      if (img.complete) {
        updateArrowPosition();
      } else {
        img.addEventListener('load', updateArrowPosition, { once: true });
      }
    });

    window.addEventListener('resize', () => {
      updateDots();
      updateArrowPosition();
      updateArrowStates();
    }, { passive: true });

    window.addEventListener('load', () => {
      updateDots();
      updateArrowPosition();
      updateArrowStates();
    }, { passive: true });

    // Category Tabs Filtering
    filterPills.forEach((btn) => {
      btn.addEventListener('click', () => {
        const cat = btn.getAttribute('data-filter-tab');
        filterPills.forEach((p) => {
          if (p === btn) {
            p.classList.add('bg-black', 'text-white', 'shadow-xs');
            p.classList.remove('bg-white', 'text-[#4B5563]', 'border', 'bg-[#2B1B47]');
          } else {
            p.classList.remove('bg-black', 'text-white', 'shadow-xs', 'bg-[#2B1B47]');
            p.classList.add('bg-white', 'text-[#4B5563]', 'border');
          }
        });

        // Filter cards (supports comma-separated multi-category matching)
        const cards = Array.from(shopSection.querySelectorAll('[data-product-card]'));
        cards.forEach((card) => {
          const cardCatRaw = (card.getAttribute('data-product-category') || card.getAttribute('data-category') || '').toLowerCase();
          const cardCats = cardCatRaw
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
          const isMatch = cat === 'all' || cardCats.includes(cat.toLowerCase()) || cardCatRaw.includes(cat.toLowerCase());
          if (isMatch) {
            card.classList.remove('hidden');
            card.hidden = false;
            card.style.removeProperty('display');
          } else {
            card.classList.add('hidden');
            card.hidden = true;
            card.style.setProperty('display', 'none', 'important');
          }
        });

        // Update first and last visible card classes for mobile 16px margins
        cards.forEach((c) => c.classList.remove('is-first-visible', 'is-last-visible'));
        const visibleCards = cards.filter((c) => !c.classList.contains('hidden') && !c.hidden && c.style.display !== 'none');
        if (visibleCards.length > 0) {
          visibleCards[0].classList.add('is-first-visible');
          visibleCards[visibleCards.length - 1].classList.add('is-last-visible');
        }

        scrollContainer.scrollTo({ left: 0, behavior: 'smooth' });
        setTimeout(updateDots, 100);
        setTimeout(updateArrowPosition, 100);
        setTimeout(updateArrowStates, 100);
      });
    });

    updateArrowPosition();
    updateArrowStates();
    setTimeout(updateDots, 100);
    setTimeout(updateArrowPosition, 100);
    setTimeout(updateArrowStates, 100);
    setTimeout(updateDots, 400);
    setTimeout(updateArrowPosition, 400);
    setTimeout(updateArrowStates, 400);
    setTimeout(updateDots, 1000);
    setTimeout(updateArrowPosition, 1000);
    setTimeout(updateArrowStates, 1000);
  }

  // =========================================================================
  // 8. PET REELS CAROUSEL & HOVER VIDEO PLAYBACK (WITH SOUND)
  // =========================================================================
  function initPetReels() {
    const section = document.getElementById('stories');
    if (!section) return;

    const carousel = section.querySelector('[data-reels-carousel]');
    const prevBtn = section.querySelector('[data-reels-prev]');
    const nextBtn = section.querySelector('[data-reels-next]');
    const dotsContainer = section.querySelector('[data-reels-dots]');
    const dots = section.querySelectorAll('[data-reels-dot]');
    const cards = section.querySelectorAll('[data-reel-card]');

    const getStep = () => {
      if (cards.length >= 2) {
        const diff = cards[1].offsetLeft - cards[0].offsetLeft;
        if (diff > 0) return diff;
      }
      const firstCard = cards[0];
      return firstCard ? firstCard.offsetWidth + 16 : 280;
    };

    const getPerView = () => {
      if (!carousel || !cards.length) return 1;
      const step = getStep();
      const firstW = cards[0].offsetWidth || step;
      const gap = Math.max(0, step - firstW);
      return Math.max(1, Math.round((carousel.clientWidth + gap) / step));
    };

    const getPagesCount = () => {
      if (!carousel || !cards.length) return 1;
      const isScrollable = carousel.scrollWidth > carousel.clientWidth + 8;
      if (!isScrollable) return 1;
      return Math.max(1, cards.length - getPerView() + 1);
    };

    function updateArrowVisibility() {
      if (!carousel || !prevBtn || !nextBtn) return;
      const isScrollable = carousel.scrollWidth > carousel.clientWidth + 8;
      if (!isScrollable) {
        prevBtn.style.display = 'none';
        nextBtn.style.display = 'none';
        if (dotsContainer) dotsContainer.style.display = 'none';
        return;
      }
      prevBtn.style.display = 'flex';
      nextBtn.style.display = 'flex';
      if (dotsContainer) dotsContainer.style.display = 'flex';
      prevBtn.disabled = carousel.scrollLeft <= 5;
      nextBtn.disabled = carousel.scrollLeft + carousel.clientWidth >= carousel.scrollWidth - 8;
    }

    function updateDots() {
      if (!carousel || !dots.length) return;
      const pages = getPagesCount();
      const step = getStep();
      const maxScroll = Math.max(0, carousel.scrollWidth - carousel.clientWidth);
      let activeIndex = step > 0 ? Math.round(carousel.scrollLeft / step) : 0;
      if (carousel.scrollLeft >= maxScroll - 8) {
        activeIndex = pages - 1;
      }
      activeIndex = Math.min(pages - 1, Math.max(0, activeIndex));

      dots.forEach((dot, idx) => {
        dot.style.display = idx < pages ? 'inline-block' : 'none';
        const isActive = idx === activeIndex;
        dot.classList.toggle('active', isActive);
        dot.setAttribute('aria-current', isActive ? 'true' : 'false');
      });
    }

    if (carousel && prevBtn && nextBtn) {
      prevBtn.addEventListener('click', () => {
        carousel.scrollBy({ left: -getStep(), behavior: 'smooth' });
      });
      nextBtn.addEventListener('click', () => {
        carousel.scrollBy({ left: getStep(), behavior: 'smooth' });
      });

      carousel.addEventListener('scroll', () => {
        updateArrowVisibility();
        updateDots();
      }, { passive: true });

      window.addEventListener('resize', () => {
        updateArrowVisibility();
        updateDots();
      }, { passive: true });

      setTimeout(() => {
        updateArrowVisibility();
        updateDots();
      }, 150);
    }

    // Pagination Dots Click Handler
    if (dots.length && carousel) {
      dots.forEach((dot) => {
        dot.addEventListener('click', (e) => {
          e.preventDefault();
          const targetIndex = parseInt(dot.getAttribute('data-reels-dot'), 10) || 0;
          const step = getStep();
          carousel.scrollTo({ left: targetIndex * step, behavior: 'smooth' });
        });
      });
    }

    // Quick Add Button Handler for each card
    const quickAddBtns = section.querySelectorAll('[data-reel-quick-add]');
    quickAddBtns.forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        const card = btn.closest('[data-reel-card]');
        if (!card) return;

        const prodId = card.getAttribute('data-product-id') || 'reel-item-' + Date.now();
        const prodName = card.getAttribute('data-product-name') || 'Wagmart Pet Essential';
        const prodPriceStr = card.getAttribute('data-product-price') || '₹399';
        const prodImg = card.getAttribute('data-product-image') || '';

        btn.style.transform = 'scale(0.92)';
        btn.style.backgroundColor = '#2F6343';
        setTimeout(() => {
          btn.style.transform = '';
          btn.style.backgroundColor = '';
        }, 320);

        const numeric = parseFloat(prodPriceStr.replace(/[^0-9.]/g, '')) || 399;
        const priceCents = Math.round(numeric * 100);

        await Cart.add(prodId, 1, true, {
          name: prodName,
          price: priceCents,
          image: prodImg,
        });
      });
    });

    // Hover-to-play / Pause-and-resume + Top-Right Play/Pause on ALL devices + Mobile Autoplay
    const isDesktopHover = () => window.matchMedia('(hover: hover) and (pointer: fine)').matches && window.innerWidth >= 1024;
    const cardControllers = new Map();

    function pauseOtherCards(activeCard) {
      cardControllers.forEach((ctrl, otherCard) => {
        if (otherCard !== activeCard) {
          ctrl.pauseVideo();
        }
      });
    }

    cards.forEach((card) => {
      const rawYtId = card.getAttribute('data-youtube-id');
      const cleanId = (typeof ReelModal !== 'undefined' && ReelModal.extractId)
        ? ReelModal.extractId(rawYtId)
        : (rawYtId ? rawYtId.trim() : '');
      const videoContainer = card.querySelector('[data-reel-video]');
      const nativeVideo = videoContainer ? videoContainer.querySelector('video') : null;
      const toggleBtn = card.querySelector('[data-reel-toggle-btn], [data-reel-audio-btn]');
      let hoverTimeout = null;
      let revealTimeout = null;
      let ytReady = false;

      function updateBtnState(isPlaying) {
        if (!toggleBtn) return;
        toggleBtn.setAttribute('aria-label', isPlaying ? 'Pause video' : 'Play video');
        toggleBtn.setAttribute('aria-pressed', isPlaying ? 'true' : 'false');
      }

      function revealVideoLayer(delayMs = 450) {
        if (revealTimeout) clearTimeout(revealTimeout);
        revealTimeout = setTimeout(() => {
          if (card.getAttribute('data-playing') === 'true' && videoContainer) {
            videoContainer.classList.remove('opacity-0', 'pointer-events-none');
            videoContainer.classList.add('opacity-100');
          }
        }, delayMs);
      }

      function playVideo(startMuted = false) {
        if (!videoContainer) return;
        if (hoverTimeout) {
          clearTimeout(hoverTimeout);
          hoverTimeout = null;
        }
        pauseOtherCards(card);
        card.setAttribute('data-playing', 'true');
        updateBtnState(true);

        if (nativeVideo) {
          nativeVideo.muted = Boolean(startMuted);
          nativeVideo.playsInline = true;
          const p = nativeVideo.play();
          if (p && typeof p.catch === 'function') {
            p.catch(() => {
              nativeVideo.muted = true;
              nativeVideo.play().catch(() => {});
            });
          }
          revealVideoLayer(0);
          return;
        }

        if (!cleanId) return;
        let iframe = videoContainer.querySelector('iframe');
        if (!iframe) {
          iframe = document.createElement('iframe');
          iframe.className = 'absolute inset-0 w-full h-full object-cover pointer-events-none border-0';
          iframe.setAttribute(
            'allow',
            'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share'
          );
          iframe.setAttribute('title', 'Wagmart Video');

          iframe.addEventListener('load', () => {
            ytReady = true;
            if (card.getAttribute('data-playing') === 'true') {
              try {
                if (startMuted) {
                  iframe.contentWindow.postMessage(JSON.stringify({ event: 'command', func: 'mute', args: [] }), '*');
                } else {
                  iframe.contentWindow.postMessage(JSON.stringify({ event: 'command', func: 'unMute', args: [] }), '*');
                  iframe.contentWindow.postMessage(JSON.stringify({ event: 'command', func: 'setVolume', args: [100] }), '*');
                }
                iframe.contentWindow.postMessage(JSON.stringify({ event: 'command', func: 'playVideo', args: [] }), '*');
              } catch (e) {}
              // Wait until YouTube's startup overlay clears before revealing the video
              revealVideoLayer(600);
            } else {
              try {
                iframe.contentWindow.postMessage(JSON.stringify({ event: 'command', func: 'pauseVideo', args: [] }), '*');
              } catch (e) {}
            }
          });

          // Omit playlist= param so YouTube NEVER renders center Prev/Next (|◀ ▶|) buttons
          iframe.src =
            'https://www.youtube-nocookie.com/embed/' +
            cleanId +
            '?autoplay=1&mute=1&controls=0&modestbranding=1&rel=0&iv_load_policy=3&playsinline=1&fs=0&disablekb=1&enablejsapi=1';
          videoContainer.appendChild(iframe);
        } else if (ytReady) {
          // Resume from exact paused timestamp with sound, revealing after YouTube's resume fade clears
          try {
            if (!startMuted) {
              iframe.contentWindow.postMessage(JSON.stringify({ event: 'command', func: 'unMute', args: [] }), '*');
              iframe.contentWindow.postMessage(JSON.stringify({ event: 'command', func: 'setVolume', args: [100] }), '*');
            }
            iframe.contentWindow.postMessage(JSON.stringify({ event: 'command', func: 'playVideo', args: [] }), '*');
          } catch (e) {}
          revealVideoLayer(350);
        }
      }

      function pauseVideo() {
        if (hoverTimeout) {
          clearTimeout(hoverTimeout);
          hoverTimeout = null;
        }
        if (revealTimeout) {
          clearTimeout(revealTimeout);
          revealTimeout = null;
        }
        card.removeAttribute('data-playing');
        updateBtnState(false);

        // Immediately hide video layer so YouTube's pause overlay never shows
        if (videoContainer) {
          videoContainer.classList.remove('opacity-100');
          videoContainer.classList.add('opacity-0', 'pointer-events-none');
        }

        if (nativeVideo) {
          try {
            nativeVideo.pause();
          } catch (e) {}
          return;
        }

        const iframe = videoContainer ? videoContainer.querySelector('iframe') : null;
        if (iframe) {
          // Pause in place — preserves current timestamp so re-hover resumes from here
          try {
            iframe.contentWindow.postMessage(JSON.stringify({ event: 'command', func: 'pauseVideo', args: [] }), '*');
          } catch (e) {}
        }
      }

      cardControllers.set(card, { playVideo, pauseVideo });

      // Top-Right Play / Pause button (ALL devices — plays with sound)
      if (toggleBtn) {
        toggleBtn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (card.getAttribute('data-playing') === 'true') {
            card.dataset.userPaused = 'true';
            pauseVideo();
          } else {
            delete card.dataset.userPaused;
            playVideo(false);
          }
        });
      }

      // Desktop Hover -> Play with sound & show bottom product pill; Leave -> Pause (preserving position); Re-hover -> Resume
      card.addEventListener('mouseenter', () => {
        if (isDesktopHover()) {
          delete card.dataset.userPaused;
          hoverTimeout = setTimeout(() => playVideo(false), 100);
        }
      });

      card.addEventListener('mouseleave', () => {
        if (isDesktopHover()) {
          pauseVideo();
        }
      });

      // Click on card (outside product pill / quick-add / toggle button) toggles Play / Pause with sound
      card.addEventListener('click', (e) => {
        if (e.target.closest('[data-reel-toggle-btn], [data-reel-audio-btn], [data-reel-quick-add]')) return;
        if (e.target.closest('[data-product-link], [data-product-pill]')) {
          const url = card.getAttribute('data-product-url');
          if (url && url !== '#shop' && url !== '#') {
            window.location.href = url;
          }
          return;
        }
        e.preventDefault();
        if (card.getAttribute('data-playing') === 'true') {
          card.dataset.userPaused = 'true';
          pauseVideo();
        } else {
          delete card.dataset.userPaused;
          playVideo(false);
        }
      });
    });

    // Mobile & Touch Autoplay: auto-play visible card (muted per browser autoplay rules, sound on tap)
    if ('IntersectionObserver' in window && cards.length) {
      const mobileAutoObserver = new IntersectionObserver(
        (entries) => {
          if (isDesktopHover()) return;
          entries.forEach((entry) => {
            const card = entry.target;
            const ctrl = cardControllers.get(card);
            if (!ctrl) return;
            if (entry.isIntersecting && entry.intersectionRatio >= 0.6) {
              if (card.dataset.userPaused !== 'true') {
                ctrl.playVideo(true);
              }
            } else {
              delete card.dataset.userPaused;
              if (card.getAttribute('data-playing') === 'true') {
                ctrl.pauseVideo();
              }
            }
          });
        },
        { threshold: [0.2, 0.6] }
      );
      cards.forEach((card) => mobileAutoObserver.observe(card));
    }
  }

  // =========================================================================
  // 9. FAQ ACCORDION
  // =========================================================================
  function initFAQ() {
    const faqContainer = document.getElementById('faq');
    if (!faqContainer) return;

    const buttons = faqContainer.querySelectorAll('[data-faq-toggle]');
    buttons.forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        const row = btn.closest('[data-faq-item]');
        if (!row) return;

        const isCurrentlyOpen = row.getAttribute('data-faq-open') === 'true';

        // Close others
        faqContainer.querySelectorAll('[data-faq-item]').forEach((r) => {
          r.setAttribute('data-faq-open', 'false');
          r.classList.remove('shadow-[0_4px_20px_rgba(0,0,0,0.05)]');
          r.classList.add('shadow-[0_2px_10px_rgba(0,0,0,0.03)]');
          const num = r.querySelector('[data-faq-num]');
          if (num) {
            num.classList.remove('text-[#7a46e5]');
            num.classList.add('text-[#192226]');
          }
          const content = r.querySelector('[data-faq-content]');
          const icon = r.querySelector('[data-faq-icon]');
          if (content) {
            content.style.gridTemplateRows = '0fr';
            content.style.opacity = '0';
          }
          if (icon) {
            icon.innerHTML = '+';
            icon.className = 'w-6 h-6 sm:w-7 sm:h-7 rounded-full flex items-center justify-center shrink-0 bg-[#192226] text-white transition-colors';
          }
        });

        // Toggle clicked
        if (!isCurrentlyOpen) {
          row.setAttribute('data-faq-open', 'true');
          row.classList.remove('shadow-[0_2px_10px_rgba(0,0,0,0.03)]');
          row.classList.add('shadow-[0_4px_20px_rgba(0,0,0,0.05)]');
          const num = row.querySelector('[data-faq-num]');
          if (num) {
            num.classList.remove('text-[#192226]');
            num.classList.add('text-[#7a46e5]');
          }
          const content = row.querySelector('[data-faq-content]');
          const icon = row.querySelector('[data-faq-icon]');
          if (content) {
            content.style.gridTemplateRows = '1fr';
            content.style.opacity = '1';
          }
          if (icon) {
            icon.innerHTML = '&minus;';
            icon.className = 'w-6 h-6 sm:w-7 sm:h-7 rounded-full flex items-center justify-center shrink-0 bg-[#192226] text-white transition-colors';
          }
        }
      });
    });
  }

  // =========================================================================
  // 10. GLOBAL EVENT LISTENERS DELEGATION
  // =========================================================================
  function initEventListeners() {
    document.addEventListener('click', (e) => {
      // 1. Open Cart
      if (e.target.closest('[data-open-cart]')) {
        e.preventDefault();
        Cart.openDrawer();
        return;
      }

      // 2. Close Cart
      if (e.target.closest('[data-close-cart]')) {
        e.preventDefault();
        Cart.closeDrawer();
        return;
      }

      // 3. Open Wishlist
      if (e.target.closest('[data-open-wishlist]')) {
        e.preventDefault();
        Wishlist.open();
        return;
      }

      // 4. Close Wishlist
      if (e.target.closest('[data-close-wishlist]')) {
        e.preventDefault();
        Wishlist.close();
        return;
      }

      // 5-6. Search open/close is handled by assets/header.js

      // 7. Toggle Wishlist Button on Product Card or Product Details Page (PDP)
      const wishBtn = e.target.closest('[data-wishlist-btn], [data-wishlist-toggle]');
      if (wishBtn) {
        e.stopPropagation();
        e.preventDefault();
        const card = wishBtn.closest('[data-product-card]');
        if (card) {
          const id =
            card.getAttribute('data-product-id') ||
            wishBtn.getAttribute('data-product-id') ||
            wishBtn.getAttribute('data-wishlist-toggle');
          const name =
            card.getAttribute('data-product-name') ||
            card.getAttribute('data-title') ||
            card.querySelector('.wm-card__title')?.textContent?.trim() ||
            '';
          const priceRaw =
            card.getAttribute('data-product-price') ||
            card.getAttribute('data-price') ||
            card.querySelector('[data-price-val]')?.textContent?.trim() ||
            '';
          const price = priceRaw
            ? String(priceRaw).startsWith('₹')
              ? String(priceRaw)
              : '₹' + String(priceRaw).replace(/[^\d.,]/g, '')
            : '';
          const image =
            card.getAttribute('data-product-image') ||
            card.getAttribute('data-image') ||
            card.querySelector('img')?.src ||
            '';
          const url =
            card.getAttribute('data-product-url') ||
            card.getAttribute('data-url') ||
            card.querySelector('a[href]')?.getAttribute('href') ||
            '';
          Wishlist.toggle({ id, name, price, priceDisplay: price, image, url });
        } else if (wishBtn.hasAttribute('data-pdp-wishlist')) {
          const pdpRoot = wishBtn.closest('product-page') || document;
          const id =
            wishBtn.getAttribute('data-product-id') ||
            pdpRoot.querySelector('[data-variant-id-input]')?.value ||
            pdpRoot.getAttribute?.('data-product-id') ||
            'pet-grooming-glove';
          const name =
            wishBtn.getAttribute('data-product-name') ||
            pdpRoot.querySelector('.wm-buy-box__title')?.textContent?.trim() ||
            'Wagmart Product';
          const price =
            wishBtn.getAttribute('data-product-price') ||
            pdpRoot.querySelector('[data-price-current]')?.textContent?.trim() ||
            '';
          const image =
            wishBtn.getAttribute('data-product-image') ||
            pdpRoot.querySelector('.wm-gallery__img')?.src ||
            '';
          const url =
            wishBtn.getAttribute('data-product-url') ||
            pdpRoot.getAttribute?.('data-product-url') ||
            window.location.pathname;
          Wishlist.toggle({ id: String(id), name, price, priceDisplay: price, image, url });
        }
        return;
      }

      // 7b. Add to Cart from Cart Drawer "Customers Also Bought" Upsell Card
      const upsellBtn = e.target.closest('[data-cart-upsell-add]');
      if (upsellBtn) {
        e.stopPropagation();
        e.preventDefault();
        const variantId = upsellBtn.getAttribute('data-variant-id') || upsellBtn.getAttribute('data-product-id');
        if (!variantId) return;
        const title = upsellBtn.getAttribute('data-product-title') || 'Wagmart Pet Essential';
        const price = parseInt(upsellBtn.getAttribute('data-product-price') || '0', 10) || 33000;
        const compare_at_price = parseInt(upsellBtn.getAttribute('data-product-compare-price') || '0', 10) || 0;
        const image = upsellBtn.getAttribute('data-product-image') || '';
        const url = upsellBtn.getAttribute('data-product-url') || '/collections/all';

        const prevText = upsellBtn.textContent;
        upsellBtn.disabled = true;
        upsellBtn.textContent = '...';
        Cart.add(variantId, 1, false, { name: title, title, price, compare_at_price, image, url }).finally(() => {
          upsellBtn.disabled = false;
          upsellBtn.textContent = prevText || 'ADD';
        });
        return;
      }

      // 8. Add to Cart from Product Card (Do NOT open drawer, show stepper directly with default 1)
      const addBtn = e.target.closest('[data-add-to-cart]');
      if (addBtn) {
        e.stopPropagation();
        e.preventDefault();
        const card = addBtn.closest('[data-product-card]');
        if (card) {
          const id = card.getAttribute('data-product-id');
          const name = card.getAttribute('data-product-name') || card.getAttribute('data-title') || 'Pet Care Essential';
          const priceRaw = card.getAttribute('data-product-price') || card.getAttribute('data-price') || '';
          const price =
            parseInt(String(priceRaw).replace(/[^0-9]/g, ''), 10) * 100 || 33000;
          const compareRaw =
            card.getAttribute('data-product-compare-price') ||
            card.getAttribute('data-product-original-price') ||
            card.getAttribute('data-compare-price') ||
            '';
          const compare_at_price =
            parseInt(String(compareRaw).replace(/[^0-9]/g, ''), 10) * 100 || 0;
          const vendor = card.getAttribute('data-product-vendor') || 'Wagmart';
          const image = card.getAttribute('data-product-image') || card.getAttribute('data-image') || '';
          const url = card.getAttribute('data-product-url') || card.getAttribute('data-url') || '/collections/all';

          // Immediately switch button to stepper with default quantity 1 on ONLY this card
          const stepper = card.querySelector('[data-card-stepper]');
          const qtyDisplay = card.querySelector('[data-card-qty]');
          const qvBtn = card.querySelector('.wm-card__btn-qv');
          addBtn.classList.add('hidden');
          addBtn.hidden = true;
          addBtn.style.setProperty('display', 'none', 'important');
          if (qvBtn) qvBtn.classList.add('hidden');
          if (stepper) {
            stepper.classList.remove('hidden');
            stepper.hidden = false;
            stepper.style.removeProperty('display');
          }
          if (qtyDisplay) qtyDisplay.textContent = '1';

          Cart.add(id, 1, false, { name, title: name, price, compare_at_price, vendor, image, url });
        }
        return;
      }

      // 9. Card Quantity Stepper (+ / -) -> When 1 is decremented, removes item and restores Add to Cart button
      const cardQtyBtn = e.target.closest('[data-card-stepper-btn]');
      if (cardQtyBtn) {
        e.stopPropagation();
        e.preventDefault();
        const card = cardQtyBtn.closest('[data-product-card]');
        if (card) {
          const id = card.getAttribute('data-product-id');
          const delta = parseInt(cardQtyBtn.getAttribute('data-delta'), 10) || 0;
          const currentItem = WagmartState.cart.items.find(
            (i) =>
              String(i.id) === String(id) ||
              (i.variant_id && String(i.variant_id) === String(id)) ||
              (i.product_id && String(i.product_id) === String(id))
          );
          const qtyDisplay = card.querySelector('[data-card-qty]');
          const domQty = parseInt(qtyDisplay?.textContent?.trim() || '1', 10);
          const currentQty = domQty || (currentItem ? Number(currentItem.quantity) || 1 : 1);
          const newQty = Math.max(0, currentQty + delta);

          const addBtn = card.querySelector('[data-add-to-cart]');
          const qvBtn = card.querySelector('.wm-card__btn-qv');
          const stepper = card.querySelector('[data-card-stepper]');

          if (newQty <= 0) {
            // Remove item from cart and immediately revert card to Add to Cart button
            if (stepper) {
              stepper.classList.add('hidden');
              stepper.hidden = true;
              stepper.style.setProperty('display', 'none', 'important');
            }
            if (addBtn) {
              addBtn.classList.remove('hidden');
              addBtn.hidden = false;
              addBtn.style.removeProperty('display');
            }
            if (qvBtn) qvBtn.classList.remove('hidden');
            if (qtyDisplay) qtyDisplay.textContent = '1';
            Cart.update(currentItem?.key || id, 0);
          } else {
            if (qtyDisplay) qtyDisplay.textContent = newQty;
            Cart.update(currentItem?.key || id, newQty);
          }
        }
        return;
      }

      // 9.1 Prevent clicks inside stepper from triggering navigation or modal
      const cardStepper = e.target.closest('[data-card-stepper]');
      if (cardStepper) {
        e.stopPropagation();
        e.preventDefault();
        return;
      }

      // 10. Drawer Quantity Stepper
      const cartQtyBtn = e.target.closest('[data-cart-qty-btn]');
      if (cartQtyBtn) {
        e.preventDefault();
        if (cartQtyBtn.disabled) return;
        const key = cartQtyBtn.getAttribute('data-key');
        const delta = parseInt(cartQtyBtn.getAttribute('data-cart-qty-btn'), 10);
        const item = WagmartState.cart.items.find(
          (i) => String(i.key) === String(key) || String(i.id) === String(key)
        );
        if (item) {
          const itemVarKey = String(item.variant_id || item.id || '');
          const maxStock =
            window.WagmartMaxStock && typeof window.WagmartMaxStock[itemVarKey] === 'number'
              ? window.WagmartMaxStock[itemVarKey]
              : 99;
          const currentQty = Number(item.quantity) || 1;
          if (delta > 0 && currentQty >= maxStock) {
            cartQtyBtn.disabled = true;
            return;
          }
          const nextQty = Math.min(maxStock, Math.max(0, currentQty + delta));
          Cart.update(key, nextQty);
        }
        return;
      }

      // 11. Drawer Remove Item
      const cartRemoveBtn = e.target.closest('[data-cart-remove]');
      if (cartRemoveBtn) {
        e.preventDefault();
        const key = cartRemoveBtn.getAttribute('data-cart-remove');
        Cart.update(key, 0);
        return;
      }

      // 12. Drawer Clear All
      if (e.target.closest('[data-clear-cart]')) {
        e.preventDefault();
        Cart.clear();
        return;
      }

      // 13. Wishlist Remove Item
      const wishRemoveBtn = e.target.closest('[data-wishlist-remove]');
      if (wishRemoveBtn) {
        e.preventDefault();
        const id = wishRemoveBtn.getAttribute('data-wishlist-remove');
        Wishlist.remove(id);
        return;
      }

      // 13b. Wishlist Clear All
      if (e.target.closest('[data-wishlist-clear]')) {
        e.preventDefault();
        Wishlist.clear();
        return;
      }

      // 14. Wishlist Move to Cart
      const wishAddCartBtn = e.target.closest('[data-wishlist-add-cart]');
      if (wishAddCartBtn) {
        e.preventDefault();
        const id = wishAddCartBtn.getAttribute('data-wishlist-add-cart');
        const prod = WagmartState.wishlist.find((p) => String(p.id) === String(id));
        const priceDigits = prod ? parseInt(String(prod.priceDisplay || prod.price || '0').replace(/[^\d]/g, ''), 10) || 0 : 0;
        const meta = prod
          ? {
              name: prod.name,
              title: prod.name,
              price: priceDigits > 0 ? priceDigits * 100 : 0,
              image: prod.image || '',
              url: prod.url || '/collections/all',
            }
          : {};
        Wishlist.remove(id);
        Wishlist.close();
        Cart.add(id, 1, true, meta);
        return;
      }

      // 15. Quick View Trigger (Universal for Collection Cards, Header Cards, and all eye buttons)
      const qvTrigger = e.target.closest('[data-plp-qv-trigger], [data-quick-view], [data-quick-view-trigger], .wm-card__qv');
      if (qvTrigger) {
        e.preventDefault();
        e.stopPropagation();
        if (typeof e.stopImmediatePropagation === 'function') {
          e.stopImmediatePropagation();
        }
        const card = qvTrigger.closest('[data-product-card]') || qvTrigger.closest('.wm-card');
        const handle = qvTrigger.getAttribute('data-quick-view') || qvTrigger.getAttribute('data-product-id');
        QuickView.open(card || handle, qvTrigger);
        return;
      }

      // 15.1 Clicking a Product Card opens its Product Details Page (NOT a popup)
      const clickedCard = e.target.closest('[data-product-card], .wm-card');
      if (
        clickedCard &&
        !clickedCard.hasAttribute('data-pdp-action-root') &&
        !clickedCard.hasAttribute('data-qv-card-proxy') &&
        !e.target.closest('#wm-quick-view-modal') &&
        !e.target.closest('button') &&
        !e.target.closest('a') &&
        !e.target.closest('[data-card-stepper]') &&
        !e.target.closest('[data-plp-qv-trigger]') &&
        !e.target.closest('[data-quick-view]') &&
        !e.target.closest('[data-quick-view-trigger]')
      ) {
        const targetUrl =
          clickedCard.getAttribute('data-product-url') ||
          clickedCard.getAttribute('data-url') ||
          clickedCard.querySelector('a[href]')?.getAttribute('href');
        if (targetUrl && targetUrl !== '#') {
          window.location.href = targetUrl;
          return;
        }
      }

      // 16. Close Quick View
      if (e.target.closest('[data-close-quick-view], [data-qv-close]')) {
        e.preventDefault();
        e.stopPropagation();
        QuickView.close();
        return;
      }

      // 16.1 Quick View Gallery Thumbnails & Dots
      const qvThumb = e.target.closest('[data-qv-thumb]');
      if (qvThumb) {
        e.preventDefault();
        e.stopPropagation();
        const idx = parseInt(qvThumb.getAttribute('data-qv-thumb'), 10);
        if (!isNaN(idx)) QuickView.setGalleryImage(idx);
        return;
      }

      const qvDot = e.target.closest('[data-qv-dot]');
      if (qvDot) {
        e.preventDefault();
        e.stopPropagation();
        const idx = parseInt(qvDot.getAttribute('data-qv-dot'), 10);
        if (!isNaN(idx)) QuickView.setGalleryImage(idx);
        return;
      }

      // 16.2 Quick View Gallery Prev / Next Buttons
      if (e.target.closest('[data-qv-prev]')) {
        e.preventDefault();
        e.stopPropagation();
        QuickView.setGalleryImage(QuickView.currentImageIndex - 1);
        return;
      }

      if (e.target.closest('[data-qv-next]')) {
        e.preventDefault();
        e.stopPropagation();
        QuickView.setGalleryImage(QuickView.currentImageIndex + 1);
        return;
      }

      // 16.3 Quick View Option Selection
      const qvOptBtn = e.target.closest('[data-qv-option-btn]');
      if (qvOptBtn) {
        e.preventDefault();
        e.stopPropagation();
        const optIdx = parseInt(qvOptBtn.getAttribute('data-option-index'), 10) || 0;
        const optVal = qvOptBtn.getAttribute('data-option-value') || '';
        QuickView.selectOption(optIdx, optVal);
        return;
      }

      // 16.4 Quick View Quantity Stepper (- / +)
      const qvAtcDelta = e.target.closest('[data-qv-atc-delta]');
      if (qvAtcDelta) {
        e.preventDefault();
        e.stopPropagation();
        const delta = parseInt(qvAtcDelta.getAttribute('data-qv-atc-delta'), 10) || 0;
        if (delta !== 0) {
          QuickView.changeStepperQty(delta);
        }
        return;
      }

      const qvDec = e.target.closest('[data-qv-qty-dec]');
      if (qvDec) {
        e.preventDefault();
        e.stopPropagation();
        QuickView.setQuantity(QuickView.getQuantity() - 1);
        return;
      }

      const qvInc = e.target.closest('[data-qv-qty-inc]');
      if (qvInc) {
        e.preventDefault();
        e.stopPropagation();
        QuickView.setQuantity(QuickView.getQuantity() + 1);
        return;
      }

      // 17. Add to Cart from Quick View Drawer
      const qvAddBtn = e.target.closest('[data-qv-add], [data-qv-atc]');
      if (qvAddBtn) {
        e.preventDefault();
        e.stopPropagation();
        QuickView.addToCart();
        return;
      }

      // 17.1 Buy It Now from Quick View Drawer
      const qvBuyBtn = e.target.closest('[data-qv-buy-now]');
      if (qvBuyBtn) {
        e.preventDefault();
        e.stopPropagation();
        QuickView.buyNow();
        return;
      }

      // 17.2 View Full Details / Product Link inside Quick View Modal -> Open PDP
      const qvNavLink = e.target.closest('[data-qv-full-link], [data-qv-title-link], [data-qv-image-link]');
      if (qvNavLink) {
        e.preventDefault();
        e.stopPropagation();
        const destUrl =
          (QuickView.currentProduct && QuickView.currentProduct.url) ||
          qvNavLink.getAttribute('href') ||
          '/collections/all';
        window.location.href = destUrl;
        return;
      }

      // 18. Reel Trigger (Popup modal removed; inline video on hover active)
      const reelCard = e.target.closest('[data-reel-card]');
      if (reelCard) {
        return;
      }

      // 19. Close Reel Modal
      if (e.target.closest('[data-close-reel]')) {
        e.preventDefault();
        ReelModal.close();
        return;
      }

      // 20. Mobile menu drawer is handled by assets/header.js

      // 21. Navigate to Collection Page on [data-collection-url] cards
      const colCard = e.target.closest('[data-collection-url]');
      if (colCard && !e.target.closest('a[href]')) {
        const targetColUrl = colCard.getAttribute('data-collection-url');
        if (targetColUrl) {
          e.preventDefault();
          window.location.href = targetColUrl;
          return;
        }
      }

      // 22. Smooth Scroll to #shop (or navigate to /collections/all)
      const shopScrollBtn = e.target.closest('[data-scroll-to-shop]');
      if (shopScrollBtn) {
        e.preventDefault();
        Cart.closeDrawer();
        Wishlist.close();
        const shop = document.getElementById('shop');
        if (shop) {
          shop.scrollIntoView({ behavior: 'smooth' });
        } else {
          window.location.href = '/collections/all';
        }
        return;
      }
    });

    // Cart Drawer Form Submit Listener (Awaits pending Cart API updates before proceeding to checkout)
    document.addEventListener('submit', async (e) => {
      const drawerForm = e.target.closest('#cart-drawer-form');
      if (drawerForm) {
        if (Cart._pendingPromise) {
          e.preventDefault();
          const checkoutBtn = drawerForm.querySelector('button[type="submit"][name="checkout"], .wm-btn--primary');
          if (checkoutBtn) {
            checkoutBtn.disabled = true;
            checkoutBtn.setAttribute('aria-busy', 'true');
          }
          try {
            await Cart._pendingPromise;
          } catch (err) {}
          if (checkoutBtn) {
            checkoutBtn.disabled = false;
            checkoutBtn.removeAttribute('aria-busy');
          }
          drawerForm.submit();
        }
      }
    });

    // Keep Quick View ATC Stepper synchronized when cart updates externally
    const onQvCartSync = () => {
      const qvModal = QuickView.modal;
      if (qvModal && !qvModal.hidden && !qvModal.classList.contains('hidden')) {
        QuickView.syncCartStepper();
      }
    };
    document.addEventListener('wagmart:cart-updated', onQvCartSync);
    window.addEventListener('wagmart:cart-updated', onQvCartSync);

    // Keyboard ESC listener
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        Cart.closeDrawer();
        const wishlistModal = document.getElementById('wishlist-modal');
        if (wishlistModal && !wishlistModal.classList.contains('hidden')) Wishlist.close();
        const qvModal = QuickView.modal;
        if (qvModal && !qvModal.hidden && !qvModal.classList.contains('hidden')) QuickView.close();
        const reelModal = document.getElementById('reel-modal');
        if (reelModal && !reelModal.classList.contains('hidden')) ReelModal.close();
      }
    });
  }

  // Shared with assets/header.js and assets/cart.js
  window.WagmartState = WagmartState;
  window.WagmartCart = Cart;
  window.WagmartWishlist = Wishlist;
  window.WagmartFormatMoney = formatMoney;
  window.WagmartEscapeHtml = escapeHtml;
  window.WagmartQuickView = QuickView;
  window.WagmartInitFAQ = initFAQ;

  // =========================================================================
  // INITIALIZATION ON DOM READY
  // =========================================================================
  function bootTheme() {
    Cart.fetch();
    Wishlist.init();
    initHeroBanner();
    initBestSellers();
    initPetReels();
    initFAQ();
    initEventListeners();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootTheme);
  } else {
    bootTheme();
  }
})();
