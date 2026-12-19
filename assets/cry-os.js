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
    var img = gallery.querySelector("#ProductMainImage");
    var thumbs = Array.prototype.slice.call(gallery.querySelectorAll("[data-gallery-thumb]"));
    if (!img || !thumbs.length) return;

    var index = parseInt(gallery.getAttribute("data-index"), 10) || 0;

    function show(i) {
      index = (i + thumbs.length) % thumbs.length;
      var thumb = thumbs[index];
      /* the server-rendered img has a srcset which browsers prefer over
         src, so it has to go or the swapped src is silently ignored */
      img.removeAttribute("srcset");
      img.removeAttribute("sizes");
      img.src = thumb.getAttribute("data-full");
      var alt = thumb.getAttribute("data-alt");
      if (alt) img.alt = alt;
      thumbs.forEach(function (t) { t.removeAttribute("data-active"); });
      thumb.setAttribute("data-active", "true");
    }

    thumbs.forEach(function (thumb, i) {
      thumb.addEventListener("click", function (e) {
        e.preventDefault();
        show(i);
      });
    });

    var prevBtn = gallery.querySelector("[data-gallery-prev]");
    var nextBtn = gallery.querySelector("[data-gallery-next]");
    if (prevBtn) prevBtn.addEventListener("click", function () { show(index - 1); });
    if (nextBtn) nextBtn.addEventListener("click", function () { show(index + 1); });

    var touchStartX = null;
    gallery.addEventListener("touchstart", function (e) {
      touchStartX = e.touches[0].clientX;
    }, { passive: true });
    gallery.addEventListener("touchend", function (e) {
      if (touchStartX === null) return;
      var dx = e.changedTouches[0].clientX - touchStartX;
      touchStartX = null;
      if (Math.abs(dx) < 40) return;
      show(dx < 0 ? index + 1 : index - 1);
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
