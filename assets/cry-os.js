/* CRY OS — interaction layer. Fast > responsive > usable > immersive. */
(function () {
  "use strict";

  /* ---------------------------------------------------------------------
     Cart drawer
     ------------------------------------------------------------------- */
  var drawer = document.querySelector("[data-cart-drawer]");
  var overlay = document.querySelector("[data-cart-overlay]");

  function openCart() {
    if (!drawer) return;
    drawer.setAttribute("data-open", "true");
    if (overlay) overlay.setAttribute("data-open", "true");
    document.body.style.overflow = "hidden";
  }
  function closeCart() {
    if (!drawer) return;
    drawer.removeAttribute("data-open");
    if (overlay) overlay.removeAttribute("data-open");
    document.body.style.overflow = "";
  }

  document.addEventListener("click", function (e) {
    if (e.target.closest("[data-cart-open]")) {
      e.preventDefault();
      openCart();
    }
    if (e.target.closest("[data-cart-close]") || e.target.closest("[data-cart-overlay]")) {
      closeCart();
    }
  });
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape") closeCart();
  });

  /* Re-render cart drawer contents after an add-to-cart without a full
     page reload, by re-fetching the cart-drawer section. */
  document.addEventListener("submit", function (e) {
    var form = e.target.closest('form[action*="/cart/add"]');
    if (!form) return;
    e.preventDefault();
    var formData = new FormData(form);
    fetch("/cart/add.js", { method: "POST", body: formData })
      .then(function (r) { return r.json(); })
      .then(function () { return fetch(window.location.pathname + "?sections=cart-drawer"); })
      .then(function (r) { return r.json(); })
      .then(function (data) {
        var html = data["cart-drawer"];
        if (html) {
          var tmp = document.createElement("div");
          tmp.innerHTML = html;
          var next = tmp.querySelector("[data-cart-drawer]");
          if (next && drawer) drawer.replaceWith(next);
          drawer = document.querySelector("[data-cart-drawer]");
        }
        openCart();
      })
      .catch(function () {
        /* fall back to a normal form submit if the fetch flow fails */
        form.submit();
      });
  });

  /* ---------------------------------------------------------------------
     Size pill selection (writes into a hidden variant-id input)
     ------------------------------------------------------------------- */
  document.addEventListener("click", function (e) {
    var pill = e.target.closest(".size-pill");
    if (!pill || pill.disabled) return;
    var group = pill.closest("[data-size-group]");
    if (!group) return;
    group.querySelectorAll(".size-pill").forEach(function (p) {
      p.setAttribute("aria-pressed", "false");
    });
    pill.setAttribute("aria-pressed", "true");
    var hiddenInput = group.parentElement.querySelector('[name="id"]');
    if (hiddenInput) hiddenInput.value = pill.getAttribute("data-variant-id");
  });

  /* ---------------------------------------------------------------------
     Product gallery — thumbnail click swaps the main photo in place,
     prev/next arrows and touch swipe cycle through it. Degrades to plain
     links to the full-size image file if JS fails to load.
     ------------------------------------------------------------------- */
  document.querySelectorAll("[data-product-gallery]").forEach(function (gallery) {
    var stage = gallery.querySelector(".shot");
    var img = gallery.querySelector("#ProductMainImage");
    var thumbs = Array.prototype.slice.call(gallery.querySelectorAll("[data-gallery-thumb]"));
    if (!stage || !img || !thumbs.length) return;

    var index = parseInt(gallery.getAttribute("data-index"), 10) || 0;
    var animating = false;
    var SLIDE_MS = 340;

    function setActiveThumb(i) {
      thumbs.forEach(function (t) { t.removeAttribute("data-active"); });
      thumbs[i].setAttribute("data-active", "true");
    }

    /* Slides the current photo out and the target photo in over it,
       direction-aware (1 = next/leftward, -1 = prev/rightward). Runs on a
       cloned <img> stacked on top of the real one so the swap can animate
       instead of cutting instantly, then folds the clone's src back into
       the real #ProductMainImage once the slide finishes. */
    function show(i, dir) {
      var newIndex = (i + thumbs.length) % thumbs.length;
      if (newIndex === index || animating) return;
      if (dir === undefined) dir = newIndex > index ? 1 : -1;
      animating = true;

      var thumb = thumbs[newIndex];
      var fullSrc = thumb.getAttribute("data-full");
      var alt = thumb.getAttribute("data-alt");

      var incoming = img.cloneNode(false);
      incoming.removeAttribute("id");
      incoming.removeAttribute("srcset");
      incoming.removeAttribute("sizes");
      incoming.src = fullSrc;
      if (alt) incoming.alt = alt;
      incoming.classList.add("gallery-slide-img");
      incoming.style.transform = "translateX(" + dir * 100 + "%)";
      stage.insertBefore(incoming, img.nextSibling);

      img.classList.add("gallery-slide-img");
      incoming.getBoundingClientRect(); /* force layout before transitioning */

      requestAnimationFrame(function () {
        img.style.transition = incoming.style.transition = "transform " + SLIDE_MS + "ms var(--ease)";
        img.style.transform = "translateX(" + -dir * 100 + "%)";
        incoming.style.transform = "translateX(0%)";
      });

      var done = false;
      function finish() {
        if (done) return;
        done = true;
        img.removeAttribute("srcset");
        img.removeAttribute("sizes");
        img.src = fullSrc;
        if (alt) img.alt = alt;
        img.style.transition = "";
        img.style.transform = "";
        img.classList.remove("gallery-slide-img");
        incoming.remove();
        index = newIndex;
        setActiveThumb(index);
        animating = false;
      }
      incoming.addEventListener("transitionend", finish);
      setTimeout(finish, SLIDE_MS + 80); /* fallback in case transitionend never fires */
    }

    thumbs.forEach(function (thumb, i) {
      thumb.addEventListener("click", function (e) {
        e.preventDefault();
        show(i);
      });
    });

    var prevBtn = gallery.querySelector("[data-gallery-prev]");
    var nextBtn = gallery.querySelector("[data-gallery-next]");
    if (prevBtn) prevBtn.addEventListener("click", function () { show(index - 1, -1); });
    if (nextBtn) nextBtn.addEventListener("click", function () { show(index + 1, 1); });

    var touchStartX = null;
    gallery.addEventListener("touchstart", function (e) {
      touchStartX = e.touches[0].clientX;
    }, { passive: true });
    gallery.addEventListener("touchend", function (e) {
      if (touchStartX === null) return;
      var dx = e.changedTouches[0].clientX - touchStartX;
      touchStartX = null;
      if (Math.abs(dx) < 40) return;
      show(dx < 0 ? index + 1 : index - 1, dx < 0 ? 1 : -1);
    });
  });

  /* ---------------------------------------------------------------------
     Show gallery lightbox — click a photo to view it enlarged in place,
     with its notes carried over. Never navigates away.
     ------------------------------------------------------------------- */
  document.querySelectorAll("[data-show-gallery]").forEach(function (root) {
    var photos = Array.prototype.slice.call(root.querySelectorAll(".gallery-photo"));
    var box = root.querySelector("[data-lightbox]");
    if (!photos.length || !box) return;

    var stage = box.querySelector("[data-lightbox-stage]");
    var closeBtn = box.querySelector("[data-lightbox-close]");
    var prevBtn = box.querySelector("[data-lightbox-prev]");
    var nextBtn = box.querySelector("[data-lightbox-next]");
    var current = 0;
    var lastTrigger = null;

    if (photos.length <= 1) {
      if (prevBtn) prevBtn.style.display = "none";
      if (nextBtn) nextBtn.style.display = "none";
    }

    function render(i) {
      current = (i + photos.length) % photos.length;
      stage.innerHTML = "";
      Array.prototype.forEach.call(photos[current].children, function (child) {
        if (child.hasAttribute("data-lightbox-open")) return;
        stage.appendChild(child.cloneNode(true));
      });
    }

    function open(i, trigger) {
      lastTrigger = trigger || null;
      render(i);
      box.classList.add("is-open");
      document.body.style.overflow = "hidden";
      closeBtn.focus();
    }

    function close() {
      box.classList.remove("is-open");
      document.body.style.overflow = "";
      stage.innerHTML = "";
      if (lastTrigger) lastTrigger.focus();
    }

    photos.forEach(function (photo, i) {
      var trigger = photo.querySelector("[data-lightbox-open]");
      if (trigger) trigger.addEventListener("click", function () { open(i, trigger); });
    });

    closeBtn.addEventListener("click", close);
    if (prevBtn) prevBtn.addEventListener("click", function () { render(current - 1); });
    if (nextBtn) nextBtn.addEventListener("click", function () { render(current + 1); });

    box.addEventListener("click", function (e) {
      if (e.target === box) close();
    });

    document.addEventListener("keydown", function (e) {
      if (!box.classList.contains("is-open")) return;
      if (e.key === "Escape") close();
      else if (e.key === "ArrowLeft") render(current - 1);
      else if (e.key === "ArrowRight") render(current + 1);
    });
  });

  /* ---------------------------------------------------------------------
     Boot sequence — first homepage visit only, session-gated
     ------------------------------------------------------------------- */
  var boot = document.querySelector("[data-boot-sequence]");
  if (boot) {
    var seen = sessionStorage.getItem("cryOsBooted");
    if (seen) {
      boot.setAttribute("data-skip", "true");
      boot.querySelectorAll("[data-boot-line]").forEach(function (line) {
        line.style.opacity = "1";
      });
    } else {
      try { sessionStorage.setItem("cryOsBooted", "1"); } catch (err) {}
      var lines = boot.querySelectorAll("[data-boot-line]");
      lines.forEach(function (line, i) {
        line.style.opacity = "0";
        setTimeout(function () {
          line.style.transition = "opacity 180ms ease";
          line.style.opacity = "1";
        }, i * 220);
      });
    }
  }
})();
