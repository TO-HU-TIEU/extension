(() => {
  // Remove only our previous mount and any legacy layout markers. Never leave
  // inline flex/position overrides on X's native composer after a reload.
  document.querySelectorAll(".xra-box").forEach((e) => e.remove());
  document.querySelectorAll(".xra-composer-stack").forEach((e) => {
    e.classList.remove("xra-composer-stack");
    for (const prop of ["flex-wrap", "align-items", "justify-content", "min-height"])
      e.style.removeProperty(prop);
  });
  document.querySelectorAll(".xra-composer-action-row").forEach((e) => {
    e.classList.remove("xra-composer-action-row");
    for (const prop of ["flex", "width", "max-width", "position", "inset"])
      e.style.removeProperty(prop);
  });
  let state = {
      postId: null,
      replies: [],
      replyHistory: [],
      topic: "",
      autoSkipTopics: [],
      selected: null,
      generated: false,
      liked: false,
    },
    invalid = false,
    mounting = false,
    observer,
    hideAdsEnabled = false,
    lastQuoteTarget = null;
  const removedHomeAds = new Map();
  const discreet = (text) =>
    String(text || "")
      .replace(/X Reply Assistant|Reply Assistant/gi, "Assistant")
      .replace(/trang X/gi, "trang hiện tại")
      .replace(/bài X/gi, "bài viết")
      .replace(/trên X/gi, "trên trang");
  function applyAiIconMask(root = document) {
    const markup = globalThis.AssistantIcons?.svg?.("generate");
    if (!markup) return;
    root.querySelectorAll?.(".ai-icon").forEach((icon) => {
      if (!icon.querySelector(".ui-icon-generate")) icon.innerHTML = markup;
      icon.style.backgroundColor = "transparent";
      icon.style.backgroundImage = "none";
      icon.style.webkitMaskImage = "none";
      icon.style.maskImage = "none";
      icon.style.opacity = "1";
    });
  }
  const contextError = (e) => /Extension context invalidated/i.test(e?.message || "");
  const safeGet = async (keys) => {
    try {
      return await chrome.storage.local.get(keys);
    } catch (e) {
      if (contextError(e)) {
        invalid = true;
        observer?.disconnect();
        return null;
      }
      throw e;
    }
  };
  const safeSet = async (data) => {
    try {
      return await chrome.storage.local.set(data);
    } catch (e) {
      if (contextError(e)) {
        invalid = true;
        observer?.disconnect();
        return false;
      }
      throw e;
    }
  };
  const safeMessage = async (data) => {
    try {
      return await chrome.runtime.sendMessage(data);
    } catch (e) {
      if (contextError(e)) {
        invalid = true;
        observer?.disconnect();
        return null;
      }
      throw e;
    }
  };
  const request = async (body) => {
    try {
      const r = await chrome.runtime.sendMessage({ type: "suggest", ...body });
      if (!r?.ok) throw new Error(r?.error || "Không tạo được gợi ý.");
      return r.data;
    } catch (e) {
      if (contextError(e)) throw new Error("Extension vừa cập nhật. Hãy tải lại trang X.");
      throw e;
    }
  };
  const safeUrl = (value, base = location.origin) => {
    try {
      return new URL(value, base);
    } catch {
      return null;
    }
  };
  const urlPath = (value, base = location.origin) => safeUrl(value, base)?.pathname || "";
  function insideQuote(element, article) {
    for (let node = element?.parentElement; node && node !== article; node = node.parentElement)
      if (
        node.dataset.testid === "quoteTweet" ||
        (node.tagName !== "A" && node.getAttribute?.("role") === "link")
      )
        return true;
    return false;
  }
  function ownPermalink(article) {
    return (
      [...(article?.querySelectorAll("a[href]") || [])].find(
        (a) =>
          a.closest("article") === article &&
          !insideQuote(a, article) &&
          a.querySelector("time") &&
          /\/[A-Za-z0-9_]{1,15}\/status\/\d+/.test(urlPath(a.href)),
      ) || null
    );
  }
  function articleFor(id) {
    return [...document.querySelectorAll('article[data-testid="tweet"]')].find(
      (a) => ownPermalink(a)?.href.match(/\/status\/(\d+)/)?.[1] === id,
    );
  }
  function currentArticle(id) {
    // On a post/Article page X also renders recommended posts after the target.
    // The reply composer can appear after those recommendations in DOM order,
    // so proximity to the composer must never outrank the status ID in the URL.
    const exact = articleFor(id);
    if (exact) return exact;
    const e = document.querySelector('[data-testid="tweetTextarea_0"]'),
      articles = [...document.querySelectorAll('main article[data-testid="tweet"]')];
    if (e) {
      const inside = e.closest('article[data-testid="tweet"]');
      if (inside) return inside;
      const before = articles.filter(
        (a) => a.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING,
      );
      if (before.length) return before.at(-1);
    }
    return articles.at(-1) || null;
  }
  const originalLabel = /^(?:hiện|xem) bản gốc$|^show original$|^view original$/i,
    scriptLanguage = globalThis.X_REPLY_LANGUAGE;
  function originalControl(article) {
    return [...(article?.querySelectorAll('button,[role="button"],a,span') || [])].find((el) =>
      originalLabel.test((el.textContent || "").trim()),
    );
  }
  function promotedArticle(article) {
    if (!article) return false;
    if (article.querySelector('[data-testid*="promoted" i],[data-testid*="sponsor" i]'))
      return true;
    const exact =
        /^(?:promoted|sponsored|ad|advertisement|quảng cáo|được quảng cáo|được tài trợ|tài trợ)$/iu,
      contains =
        /(?:promoted|sponsored|advertisement|được\s+quảng\s+cáo|quảng\s+cáo|được\s+tài\s+trợ|tài\s+trợ)/iu,
      translation = /được\s+dịch\s+từ|translated\s+from|hiện\s+bản\s+gốc|show\s+original/iu,
      ownAdLabel = (element) => {
        if (
          element.closest("article") !== article ||
          element.closest('[data-testid="quoteTweet"]') ||
          element.closest('[data-testid="tweetText"]')
        )
          return false;
        const aria = (element.getAttribute("aria-label") || "").trim().replace(/\s+/g, " "),
          text = (element.textContent || "").trim().replace(/\s+/g, " ");
        return exact.test(aria) || exact.test(text);
      };
    // X currently renders the localized "Quảng cáo" badge as plain nested
    // div/span text without a stable test id. Detect the exact label in the
    // post header, independent of X's role=link wrappers.
    if ([...article.querySelectorAll("[aria-label],span,div")].some(ownAdLabel)) return true;
    const markers = [
      ...article.querySelectorAll('[data-testid="socialContext"],[aria-label],span,div'),
    ]
      .filter((e) => e.closest("article") === article && !insideQuote(e, article))
      .slice(0, 1200);
    return markers.some((e) => {
      const label = (e.getAttribute("aria-label") || "").trim().replace(/\s+/g, " "),
        text = (e.textContent || "").trim().replace(/\s+/g, " "),
        short = text.slice(0, 220),
        compact = short.replace(translation, " ").replace(/\s+/g, " ").trim();
      if (exact.test(label) || contains.test(label)) return true;
      if (exact.test(text) || exact.test(compact)) return true;
      if (text.length <= 120 && contains.test(text)) return true;
      if (compact.length <= 120 && contains.test(compact)) return true;
      if (contains.test(short) && translation.test(short)) return true;
      return false;
    });
  }
  function applyAdHiding() {
    // Ẩn quảng cáo chỉ áp dụng cho timeline Home. Search, trang bài viết,
    // phản hồi và các màn hình khác phải giữ nguyên nội dung X.
    const isHome = /^\/home(?:\/|$)/i.test(location.pathname);
    if (!isHome) {
      document.documentElement.classList.remove("xra-hide-ads-enabled");
      for (const [article, placeholder] of removedHomeAds) {
        if (placeholder.isConnected) placeholder.replaceWith(article);
        removedHomeAds.delete(article);
      }
      removedHomeAds.clear();
      for (const article of document.querySelectorAll('article[data-testid="tweet"]')) {
        article.classList.remove("xra-hidden-ad");
      }
      return;
    }
    document.documentElement.classList.toggle("xra-hide-ads-enabled", hideAdsEnabled);
    if (!hideAdsEnabled) {
      for (const [article, placeholder] of removedHomeAds) {
        if (placeholder.isConnected) placeholder.replaceWith(article);
        removedHomeAds.delete(article);
      }
      removedHomeAds.clear();
      for (const article of document.querySelectorAll('article[data-testid="tweet"]'))
        article.classList.remove("xra-hidden-ad");
      return;
    }
    for (const article of [...document.querySelectorAll('article[data-testid="tweet"]')]) {
      const shouldHide = hideAdsEnabled && promotedArticle(article);
      if (shouldHide) {
        if (!removedHomeAds.has(article)) {
          const placeholder = document.createComment("xra-hidden-ad");
          article.before(placeholder);
          removedHomeAds.set(article, placeholder);
          article.remove();
        }
      } else article.classList.toggle("xra-hidden-ad", shouldHide);
    }
  }
  function originalTextNode(article) {
    const nodes = [...(article?.querySelectorAll('[data-testid="tweetText"]') || [])].filter(
        (n) => n.closest("article") === article && !insideQuote(n, article),
      ),
      // X can leave the original-language node in the DOM while showing a
      // translated sibling. Prefer that node even before the translation
      // toggle finishes updating its labels.
      originalForeign = nodes.find((n) => n.lang && !/^vi(?:-|$)/i.test(n.lang)),
      notTranslated = nodes.find((n) => {
        let p = n.parentElement,
          depth = 0;
        while (p && p !== article && depth++ < 4) {
          if (/translated from|dịch từ|bản dịch/i.test(p.getAttribute("aria-label") || ""))
            return false;
          p = p.parentElement;
        }
        return true;
      });
    return (
      originalForeign ||
      notTranslated ||
      nodes[0] ||
      globalThis.XArticleContent?.node(article) ||
      null
    );
  }
  function postText(article, node = originalTextNode(article)) {
    return globalThis.XArticleContent?.text(article, node) || node?.innerText?.trim() || "";
  }
  function mediaFor(article) {
    if (!article) return { mediaUrls: [], mediaCount: 0, mediaKind: "none" };
    const own = (e) =>
        e.closest("article") === article &&
        !insideQuote(e, article) &&
        !e.closest('[data-testid="card.layoutLarge.media"]'),
      elements = [
        ...article.querySelectorAll(
          '[data-testid="tweetPhoto"] img,[data-testid="videoPlayer"] img,img[src*="pbs.twimg.com/media/"],video[poster],source[src]',
        ),
      ].filter(own),
      urls = elements.flatMap((e) => [
        e.currentSrc,
        e.src,
        e.poster,
        ...(e.getAttribute("srcset") || "").split(",").map((part) => part.trim().split(/\s+/)[0]),
      ]);
    for (const el of article.querySelectorAll(
      '[style*="pbs.twimg.com"],[style*="video.twimg.com"]',
    ))
      if (own(el))
        urls.push(...((el.getAttribute("style") || "").match(/https:\/\/[^"')]+/g) || []));
    const valid = (u) => {
        try {
          const x = new URL(u);
          return (
            x.protocol === "https:" &&
            ((x.hostname === "pbs.twimg.com" &&
              /^\/(?:media|ext_tw_video_thumb|amplify_video_thumb|tweet_video_thumb)\//.test(
                x.pathname,
              )) ||
              x.hostname === "video.twimg.com")
          );
        } catch {
          return false;
        }
      },
      mediaUrls = [...new Set(urls.filter(valid))].slice(0, 4),
      hasVideo = !![...article.querySelectorAll('[data-testid="videoPlayer"],video')].find(own),
      mediaCount = [
        ...article.querySelectorAll('[data-testid="tweetPhoto"],[data-testid="videoPlayer"],video'),
      ].filter(own).length;
    return {
      mediaUrls,
      mediaCount,
      mediaKind: hasVideo ? "video_thumbnail" : mediaCount ? "images" : "none",
    };
  }
  function embeddedContext(article) {
    const quoted = [...article.querySelectorAll('[data-testid="quoteTweet"]')]
        .filter((q) => q.closest("article") === article)
        .slice(0, 2)
        .map((q) => {
          const authorLink = q.querySelector('[data-testid="User-Name"] a[href^="/"]');
          return {
            type: "quoted_post",
            author: urlPath(authorLink?.getAttribute("href") || "").split("/")[1] || "",
            text: (q.innerText || q.textContent || "").trim().replace(/\s+/g, " ").slice(0, 1200),
          };
        })
        .filter((x) => x.text),
      cards = [
        ...article.querySelectorAll(
          '[data-testid^="card."], [data-testid="card.layoutLarge.media"], [data-testid="card.layoutSmall.media"]',
        ),
      ]
        .filter((c) => c.closest("article") === article && !c.closest('[data-testid="quoteTweet"]'))
        .slice(0, 2)
        .map((c) => ({
          type: "link_preview",
          text: (c.innerText || c.textContent || "").trim().replace(/\s+/g, " ").slice(0, 800),
        }))
        .filter((x) => x.text);
    return { embedded: [...quoted, ...cards] };
  }
  function classifyXVariants({ article, text, ownMedia, embedded, targetAuthor, viewerHandle, targetKind, replyContext, turns }) {
    const quote = embedded.find((item) => item.type === "quoted_post"),
      author = String(targetAuthor || "").replace(/^@/u, "").toLowerCase(),
      viewer = String(viewerHandle || "").replace(/^@/u, "").toLowerCase(),
      quotedAuthor = String(quote?.author || "").replace(/^@/u, "").toLowerCase(),
      cleanText = String(text || "").replace(/https?:\/\/\S+/giu, "").trim(),
      hasWords = /[\p{L}\p{N}]/u.test(cleanText),
      hasEmoji = /\p{Extended_Pictographic}/u.test(cleanText),
      emojiOnly = hasEmoji && !cleanText.replace(/[\p{Extended_Pictographic}\uFE0F\u200D\p{P}\p{S}\s]/gu, "").trim(),
      hasMedia = Number(ownMedia?.mediaCount) > 0 || (ownMedia?.mediaUrls?.length || 0) > 0,
      hasLink = embedded.some((item) => item.type === "link_preview") ||
        [...(article?.querySelectorAll('[data-testid="tweetText"] a[href]') || [])].some((link) =>
          !link.closest('[data-testid="User-Name"]') && !/\/(?:hashtag|search)\//u.test(link.getAttribute("href") || ""),
        ),
      hasPoll = !!article?.querySelector('[data-testid="poll"], [role="radiogroup"]');
    let postVariant = "unknown";
    if (quote) postVariant = hasMedia ? "quote_with_media" : !quotedAuthor ? "quote_relationship_unknown" : quotedAuthor === author ? "quote_self" : "quote_other";
    else if (hasPoll) postVariant = "poll";
    else if (emojiOnly) postVariant = "emoji_only";
    else if (hasLink && !hasWords) postVariant = "link_only";
    else if (ownMedia?.mediaKind === "video_thumbnail") postVariant = "text_with_video";
    else if (hasMedia) postVariant = "text_with_images";
    else if (hasLink) postVariant = "text_with_link";
    else if (hasEmoji && hasWords) postVariant = "emoji_with_text";
    else if (hasWords) postVariant = "text_only";
    else if (hasMedia) postVariant = "media_only";

    let replyVariant = "";
    if (quote && targetKind === "comment" && turns.length) replyVariant = "reply_that_is_quote";
    else if (quote && author && author === viewer) replyVariant = "reply_to_quote_self_other";
    else if (quote && quotedAuthor && quotedAuthor === author) replyVariant = "reply_to_quote_other_self";
    else if (quote && quotedAuthor) replyVariant = "reply_to_quote_other_other";
    else if (quote) replyVariant = "reply_to_quote_relationship_unknown";
    else if (targetKind === "comment" && turns.length > 1) replyVariant = "nested_reply";
    else if (targetKind === "comment" && hasMedia) replyVariant = "reply_with_media";
    else if (targetKind === "comment" && replyContext === "reply_to_comment_on_own_post") replyVariant = "reply_own_post";
    else if (targetKind === "comment") replyVariant = "reply_other_post";
    else if (author && author === viewer) replyVariant = "reply_own_post";
    else replyVariant = "reply_other_post";
    return {
      post_variant: postVariant,
      reply_variant: replyVariant,
      quoted_author: quotedAuthor,
      quote_relation: quote ? (!quotedAuthor ? "unknown" : quotedAuthor === author ? "self_quote" : "quote_of_other") : "none",
      target_author_is_viewer: !!author && author === viewer,
      target_is_nested_reply: targetKind === "comment" && turns.length > 1,
    };
  }

  function targetPost() {
    const id = location.pathname.match(/\/status\/(\d+)/)?.[1],
      article = currentArticle(id),
      node = originalTextNode(article),
      text = postText(article, node),
      author = location.pathname.match(/^\/([^/]+)\/status/)?.[1];
    if (!id || !article) return null;
    const normalizeHandle = (value) =>
      String(value || "")
        .trim()
        .replace(/^@/u, "")
        .replace(/^\/+|\/+$/gu, "")
        .split(/[/?#]/u)[0]
        .toLowerCase();
    const profileNav =
      document.querySelector('[data-testid="AppTabBar_Profile_Link"]') ||
      [...document.querySelectorAll('a[href^="/"]')].find((link) => {
        const label = String(link.innerText || link.textContent || "").trim();
        return label === "Hồ sơ" || link.getAttribute("aria-label") === "Hồ sơ";
      });
    const accountSwitcher = document.querySelector(
      '[data-testid="SideNav_AccountSwitcher_Button"]',
    );
    const accountHandle = String(
      accountSwitcher?.innerText ||
        accountSwitcher?.textContent ||
        accountSwitcher?.getAttribute("aria-label") ||
        "",
    ).match(/@[A-Za-z0-9_]{1,15}/u)?.[0];
    const viewerHandle = normalizeHandle(profileNav?.getAttribute("href") || accountHandle);
    const ownMedia = mediaFor(article),
      embedded = embeddedContext(article).embedded,
      articles = [...document.querySelectorAll('main article[data-testid="tweet"]')],
      beforeCandidates = articles
        .slice(0, articles.indexOf(article))
        .filter((a) => !promotedArticle(a) && originalTextNode(a))
        .filter(Boolean),
      before =
        beforeCandidates.length > 8
          ? [beforeCandidates[0], ...beforeCandidates.slice(-7)]
          : beforeCandidates,
      urls = [...ownMedia.mediaUrls];
    const turns = before
      .map((a, index) => {
        const link = ownPermalink(a),
          turnMedia = mediaFor(a),
          mediaIndexes = [];
        for (const url of turnMedia.mediaUrls) {
          if (!urls.includes(url) && urls.length < 4) urls.push(url);
          if (urls.includes(url)) mediaIndexes.push(urls.indexOf(url) + 1);
        }
        return {
          turn: index + 1,
          author: urlPath(link?.href).split("/")[1] || "",
          post_id: link?.href.match(/\/status\/(\d+)(?:$|[?#/])/u)?.[1] || "",
          text: postText(a).replace(/\s+/gu, " ").slice(0, 320),
          media_count: turnMedia.mediaCount,
          media_indexes: mediaIndexes,
        };
      })
      .filter((t) => t.text);
    const targetAuthor = normalizeHandle(author),
      rootAuthor = normalizeHandle(turns[0]?.author || author),
      rootIsViewer = !!viewerHandle && rootAuthor === viewerHandle,
      targetKind = turns.length ? "comment" : "post",
      primaryPostId = turns[0]?.post_id || (targetKind === "post" ? id : ""),
      replyContext = turns.length
        ? rootIsViewer
          ? "reply_to_comment_on_own_post"
          : "reply_to_comment_on_other_post"
        : rootIsViewer
          ? "reply_to_own_post"
          : "reply_to_other_user_post";
    const variants = classifyXVariants({
      article,
      text,
      ownMedia,
      embedded,
      targetAuthor,
      viewerHandle,
      targetKind,
      replyContext,
      turns,
    });
    if (
      !text &&
      !ownMedia.mediaCount &&
      !ownMedia.mediaUrls.length &&
      !embedded.length &&
      !turns.length
    )
      return null;
    return {
      url: `https://x.com/${author}/status/${id}`,
      postId: id,
      primaryPostId,
      targetKind,
      username: author,
      text,
      viewerHandle,
      reply_context: replyContext,
      ...variants,
      context: JSON.stringify({
        order: "oldest_to_newest",
        target_author: targetAuthor,
        viewer_handle: viewerHandle,
        root_author: rootAuthor,
        root_is_viewer: rootIsViewer,
        target_kind: targetKind,
        reply_context: replyContext,
        ...variants,
        target_turn: { author: targetAuthor, text },
        conversation_depth: turns.length + 1,
        immediate_parent_turn: turns.at(-1) || null,
        instruction: text
          ? "Reply directly to target_text, which is the exact latest comment/post being answered. If it is a comment, answer its claim or tone first; use the nearest ancestor/root post only as background to resolve references. Do not reply to the root post instead of the target comment, and do not repeat the root caption."
          : "The target post has no caption or only an icon. Use its own media first; if absent, use embedded quoted_post/link_preview or visible ancestor/root posts as the context being reacted to.",
        turns,
        conversation_history: turns,
        embedded,
      }).slice(0, 3000),
      conversationHistory: turns,
      conversationDepth: turns.length + 1,
      lang: text ? scriptLanguage(text, node?.lang || "") : "",
      mediaUrls: urls,
      mediaCount: ownMedia.mediaCount + turns.reduce((sum, t) => sum + t.media_count, 0),
      mediaKind:
        ownMedia.mediaKind === "video_thumbnail"
          ? "video_thumbnail"
          : urls.length
            ? "images"
            : "none",
    };
  }
  function isQuickEnglishGreeting(text) {
    const normalized = String(text || "")
      .normalize("NFC")
      .replace(/https?:\/\/\S+/gu, "")
      .replace(/[\p{P}\p{S}\s]/gu, "")
      .toLocaleLowerCase();
    return ["goodmorning", "gm", "morning"].includes(normalized);
  }
  async function readOriginalPost() {
    const id = location.pathname.match(/\/status\/(\d+)/)?.[1],
      article = currentArticle(id),
      control = originalControl(article);
    if (control) {
      (control.closest('button,[role="button"],a') || control).click();
      for (let i = 0; i < 15 && originalControl(article); i++)
        await new Promise((resolve) => setTimeout(resolve, 100));
      if (originalControl(article))
        throw new Error("Không chuyển được về nội dung gốc. Hãy bấm “Hiện bản gốc” rồi thử lại.");
    }
    let post = targetPost();
    if (post) {
      // A bare English greeting is served by the local reply pool on the
      // first request. Do not wait for X media capture before returning it.
      const localGreeting = state.replyHistory.length === 0 && isQuickEnglishGreeting(post.text);
      let captured = {};
      if (!localGreeting) {
        const fast = true;
        for (let attempt = 0; attempt < 3; attempt++) {
          captured = await globalThis.XReplyMedia.capture(article, fast);
          const refreshed = targetPost();
          if (refreshed) post = { ...post, ...refreshed };
          if (!post.mediaCount || captured.mediaInline?.length || post.mediaUrls?.length) break;
          await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
        }
      }
      Object.assign(post, captured);
      post.publishedAt = article.querySelector("time")?.dateTime || "";
      post.generatedAt = new Date().toISOString();
      post.clientTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
      post.clientLocalHour = new Date().getHours();
    }
    return post;
  }
  function postFromArticle(article) {
    const link = ownPermalink(article),
      id = link?.href.match(/\/status\/(\d+)/)?.[1],
      author = urlPath(link?.href || "").split("/")[1] || "",
      node = originalTextNode(article),
      text = postText(article, node),
      ownMedia = mediaFor(article),
      embedded = embeddedContext(article).embedded,
      authorNode = article.querySelector('[data-testid="User-Name"]'),
      authorName = (
        authorNode?.querySelector('[dir="ltr"] span')?.textContent ||
        authorNode?.querySelector("span")?.textContent ||
        author
      ).trim(),
      avatar = (() => {
        const scopes = [
          article,
          article.parentElement,
          article.closest('[data-testid="cellInnerDiv"]') || null,
        ].filter(Boolean);
        for (const scope of scopes) {
          const found = [
            ...scope.querySelectorAll(
              '[data-testid^="UserAvatar-Container"] img,[data-testid*="Avatar"] img,img[src*="profile_images"],img[src*="pbs.twimg.com/profile_images"],img[alt*="avatar" i]',
            ),
          ].find((x) => x);
          if (found) return found;
          const small = [...scope.querySelectorAll("img")].find((x) => {
            const src = x.currentSrc || x.src || x.getAttribute("data-src") || "";
            const r = x.getBoundingClientRect?.();
            return (
              /profile_images|pbs\\.twimg\\.com/i.test(src) ||
              ((r?.width || 0) <= 80 && (r?.height || 0) <= 80)
            );
          });
          if (small) return small;
        }
        return null;
      })(),
      avatarUrl =
        avatar?.getAttribute("src") ||
        avatar?.getAttribute("data-src") ||
        avatar?.currentSrc ||
        avatar?.src ||
        avatar
          ?.closest('[style*="background-image"]')
          ?.style?.backgroundImage?.match(/url\\(["']?([^"')]+)["']?\\)/i)?.[1] ||
        "";
    if (!id || !article) return null;
    if (!text && !ownMedia.mediaCount && !ownMedia.mediaUrls.length && !embedded.length)
      return null;
    return {
      url: `https://x.com/${author}/status/${id}`,
      postId: id,
      username: author,
      authorName,
      handle: "@" + author,
      avatarUrl,
      text,
      context: JSON.stringify({
        instruction: text
          ? "Write a quote-post analysis about target_text and its media."
          : "The target post has no caption or only an icon. Use its own media first; if absent, use quoted_post/link_preview context.",
        embedded,
      }).slice(0, 3000),
      conversationHistory: [],
      conversationDepth: 1,
      lang: text ? scriptLanguage(text, node?.lang || "") : "",
      mediaUrls: ownMedia.mediaUrls,
      mediaCount: ownMedia.mediaCount,
      mediaKind: ownMedia.mediaKind,
    };
  }
  async function readQuotePost(article) {
    let post = postFromArticle(article);
    if (!post) return null;
    const mediaUrls = post.mediaUrls || [],
      needsCapture = !mediaUrls.length || mediaUrls.some(isVideoMedia);
    let captured = {};
    if (needsCapture) {
      const fast = true;
      for (let attempt = 0; attempt < 2; attempt++) {
        captured = await globalThis.XReplyMedia.capture(article, fast);
        const refreshed = postFromArticle(article);
        if (refreshed) post = { ...post, ...refreshed };
        if (captured.mediaInline?.length || post.mediaUrls?.length) break;
        if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 120));
      }
      Object.assign(post, captured);
    }
    post.publishedAt = article.querySelector("time")?.dateTime || "";
    post.generatedAt = new Date().toISOString();
    post.clientTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
    post.clientLocalHour = new Date().getHours();
    return post;
  }
  async function composeQuoteFromArticle(article, button) {
    button.disabled = true;
    button.classList.add("xra-quote-loading");
    try {
      safeMessage({ type: "openPanel" }).catch(() => {});
      const post = await readQuotePost(article);
      if (!post) throw new Error("Không đọc được bài viết để phân tích.");
      if (
        !(await safeSet({
          quoteAnalysisState: {
            status: "loading",
            postUrl: post.url,
            updatedAt: Date.now(),
            draft: "",
            quotePost: { ...post, mediaInline: [] },
          },
        }))
      )
        return;
      const s = await safeGet([
        "provider",
        "apiKey",
        "apiModel",
        "geminiKey",
        "geminiKeys",
        "geminiModel",
        "deepseekKey",
        "deepseekModel",
        "fastReplyMode",
        "quoteExtraPrompt",
      ]);
      const provider = s.provider || "gemini",
        model =
          provider === "gemini"
            ? s.geminiModel || "gemini-3.5-flash-lite"
            : provider === "deepseek"
              ? s.deepseekModel || "deepseek-flash"
              : s.apiModel || "gpt-4.1-mini",
        extraInstruction = String(s.quoteExtraPrompt || "").trim();
      const r = await safeMessage({
        type: "composeQuotePost",
        provider,
        model,
        apiKey: s.apiKey,
        geminiKey: s.geminiKey,
        geminiKeys: s.geminiKeys,
        deepseekKey: s.deepseekKey,
        extraInstruction,
        post: { ...post, fastMode: true },
      });
      if (invalid || !r) return;
      if (!r?.ok) throw new Error(r?.error || "Không tạo được bài trích dẫn.");
      await safeSet({
        quoteAnalysisState: {
          status: "ready",
          postUrl: post.url,
          updatedAt: Date.now(),
          draft: r.data.draft,
          model: r.data.model,
          quotePost: { ...post, mediaInline: [] },
        },
      });
    } catch (error) {
      if (contextError(error)) return;
      await safeSet({
        quoteAnalysisState: {
          status: "error",
          updatedAt: Date.now(),
          error: discreet(error.message),
        },
      });
    } finally {
      button.disabled = false;
      button.classList.remove("xra-quote-loading");
    }
  }
  function topActionRow(anchor, article) {
    for (
      let node = anchor?.parentElement, depth = 0;
      node && node !== article && depth < 6;
      depth++, node = node.parentElement
    ) {
      const ownButtons = [...node.querySelectorAll('button,[role="button"],a')].filter(
          (el) => el.closest("article") === article && !insideQuote(el, article),
        ),
        hasMenu = ownButtons.some(
          (el) =>
            el.matches('[data-testid="caret"]') ||
            /more|thêm|khác|more options/i.test((el.getAttribute("aria-label") || "").trim()),
        ),
        hasAnchor = ownButtons.some(
          (el) => el === anchor || el.contains(anchor) || anchor?.contains(el),
        );
      if (hasAnchor && hasMenu && ownButtons.length <= 8) return node;
    }
    return anchor?.parentElement || null;
  }
  function clearQuoteButtons() {
    document
      .querySelectorAll(".xra-quote-top-wrap,.xra-quote-floating")
      .forEach((node) => node.remove());
    document
      .querySelectorAll('article[data-testid="tweet"]')
      .forEach((article) => delete article.dataset.assistantQuoteButton);
  }
  function injectQuoteButtons() {
    const id = location.pathname.match(/^\/[^/]+\/status\/(\d+)/)?.[1];
    if (!id) {
      if (lastQuoteTarget !== null) clearQuoteButtons();
      lastQuoteTarget = null;
      return;
    }
    const target = articleFor(id);
    if (!target) {
      if (lastQuoteTarget !== id) clearQuoteButtons();
      return;
    }
    // The current target already has its control. Most X mutations are feed
    // updates; avoid rescanning every article for the same target each time.
    if (
      target.dataset.assistantQuoteButton &&
      lastQuoteTarget === id &&
      target.querySelector(".xra-quote-top-wrap,.xra-quote-floating")
    )
      return;
    lastQuoteTarget = id;
    for (const article of document.querySelectorAll('article[data-testid="tweet"]')) {
      if (article !== target) {
        article
          .querySelectorAll(".xra-quote-top-wrap,.xra-quote-floating")
          .forEach((node) => node.remove());
        delete article.dataset.assistantQuoteButton;
        continue;
      }
      if (article.dataset.assistantQuoteButton) continue;
      const link = ownPermalink(article);
      if (!link) continue;
      const own = (el) => el.closest("article") === article && !insideQuote(el, article),
        controls = [...article.querySelectorAll('button,[role="button"],a')].filter(own),
        subscribe = controls.find(
          (el) =>
            /^\d+-subscribe$/.test(el.getAttribute("data-testid") || "") ||
            /subscribe|đăng ký/i.test(
              (el.getAttribute("aria-label") || el.textContent || "").trim(),
            ),
        ),
        grok = controls.find((el) =>
          /grok|phân tích|analy/i.test(
            (el.getAttribute("aria-label") || el.textContent || "").trim(),
          ),
        ),
        caret = controls.find(
          (el) =>
            el.matches('[data-testid="caret"]') ||
            /more|thêm|khác|more options/i.test((el.getAttribute("aria-label") || "").trim()),
        );
      const anchor = subscribe || grok || caret,
        row = topActionRow(anchor, article),
        host =
          row ||
          (subscribe ? subscribe.parentElement?.parentElement : anchor?.parentElement) ||
          article;
      article.dataset.assistantQuoteButton = "1";
      const button = document.createElement("button");
      button.type = "button";
      button.className = "xra-quote-action xra-quote-top-action";
      button.title = "Viết bài trích dẫn phân tích góc nhìn";
      button.setAttribute("aria-label", "Viết bài trích dẫn phân tích góc nhìn");
      button.innerHTML =
        globalThis.AssistantIcons?.svg("quote") ||
        '<span class="ai-icon" aria-hidden="true"></span>';
      button.onclick = (event) => {
        event.preventDefault();
        event.stopPropagation();
        composeQuoteFromArticle(article, button);
      };
      const wrap = document.createElement("span");
      wrap.className = "xra-quote-top-wrap";
      wrap.append(button);
      if (anchor) {
        const slot = [...host.children].find((child) => child === anchor || child.contains(anchor));
        (slot || anchor).insertAdjacentElement("beforebegin", wrap);
      } else {
        article.classList.add("xra-quote-anchor");
        button.classList.add("xra-quote-floating");
        host.append(button);
      }
    }
  }
  const replyTextareaSelector = '[data-testid^="tweetTextarea_"][contenteditable="true"]',
    replySendButtonSelector = '[data-testid="tweetButtonInline"],[data-testid="tweetButton"]';
  const isReplyControlVisible = (node) => {
    if (!node || !node.isConnected) return false;
    const rect = node.getBoundingClientRect?.();
    if (!rect || rect.width <= 0 || rect.height <= 0) return false;
    const style = getComputedStyle(node);
    return style.display !== "none" && style.visibility !== "hidden";
  };
  const editor = () => {
    const editors = [...document.querySelectorAll(replyTextareaSelector)];
    return (
      editors.find((candidate) => isReplyControlVisible(candidate)) ||
      editors[0] ||
      document.querySelector('[data-testid="tweetTextarea_0"]')
    );
  };
  const modelFilledEditors = new WeakSet();
  const manuallyEditedEditors = new WeakSet();
  const manualReplyDrafts = new WeakMap();
  const autoFlowMutedSetting = (key) =>
    globalThis.__assistantAutoFlowRunning === true &&
    globalThis.__assistantAutoFlowPaused !== true &&
    ["autoReply", "autoSuggest"].includes(key);
  function syncAutoFlowSettingUi() {
    const update = (control, key) => {
      if (!["autoReply", "autoSuggest"].includes(key)) return;
      const muted = autoFlowMutedSetting(key),
        savedValue = control.dataset.savedEnabled === "true",
        value = muted ? false : savedValue;
      control.disabled = false;
      if (control.matches("button")) {
        control.classList.toggle("active", value);
        control.setAttribute("aria-pressed", String(value));
      } else control.checked = value;
      control.title = muted ? "Tạm tắt trong tab đang chạy tự động" : "";
    };
    document
      .querySelectorAll(".xra-box .xra-auto-reply,.xra-box .xra-auto-suggest")
      .forEach((button) => update(button, button.dataset.assistantSettingKey));
    document
      .querySelectorAll(
        '.xra-auto-panel input[data-key="autoReply"],.xra-auto-panel input[data-key="autoSuggest"]',
      )
      .forEach((input) => update(input, input.dataset.key));
  }
  document.addEventListener("assistant-auto-flow-state", syncAutoFlowSettingUi);
  let insertingGeneratedReply = false;
  const clearSubmittedEditorMarker = (editor) =>
    setTimeout(() => {
      if (!String(editor?.innerText || editor?.textContent || "").trim()) {
        modelFilledEditors.delete(editor);
        manuallyEditedEditors.delete(editor);
      }
    }, 800);
  const replyEditorFrom = (node) => {
    const direct = node?.closest?.(replyTextareaSelector);
    if (direct) return direct;
    // X's active composer is a nested div region, not a form/dialog. Walk up
    // from the send control until its nearest shared container includes the
    // editable textbox; do not rely on a form wrapper that X does not render.
    for (let root = node; root && root !== document.documentElement; root = root.parentElement) {
      const candidate = root.matches?.(replyTextareaSelector)
        ? root
        : root.querySelector?.(replyTextareaSelector);
      if (candidate && root.querySelector?.(replySendButtonSelector)) return candidate;
    }
    return null;
  };
  const normalizeReplyButtonLabel = (value) =>
      String(value || "")
        .normalize("NFKC")
        .replace(/\s+/gu, " ")
        .replace(/[.…:]+$/gu, "")
        .trim()
        .toLowerCase(),
    replyButtonLabels = new Set([
      "trả lời",
      "reply",
      "répondre",
      "responder",
      "rispondi",
      "antworten",
      "antwoorden",
      "svara",
      "odpowiedz",
      "ответить",
      "відповісти",
      "返信",
      "回复",
      "回覆",
      "답글",
      "yanıtla",
      "balas",
      "ตอบกลับ",
      "رد",
      "जवाब दें",
      "răspunde",
      "odpovědět",
      "svar",
      "vastaa",
      "válasz",
      "απάντηση",
      "השב",
    ]);
  const normalizedButtonText = (node) =>
    [
      node?.getAttribute?.("aria-label"),
      node?.getAttribute?.("title"),
      node?.innerText,
      node?.textContent,
    ]
      .map(normalizeReplyButtonLabel)
      .filter(Boolean);
  const isReplyButton = (node) =>
    normalizedButtonText(node).some((label) => replyButtonLabels.has(label));
  const sendButtonForEditor = (targetEditor) =>
    [...document.querySelectorAll(replySendButtonSelector)]
      .filter(isReplyControlVisible)
      .find(
        (button) =>
          isReplyButton(button) &&
          replyEditorFrom(button) === targetEditor &&
          !button.disabled &&
          button.getAttribute("aria-disabled") !== "true",
      ) || null;
  function replyContextType(editor, replyText) {
    const postId = location.pathname.match(/\/status\/(\d+)/)?.[1],
      article = editor?.closest?.('article[data-testid="tweet"]') || currentArticle(postId),
      textNode = originalTextNode(article),
      text = postText(article, textNode),
      media = mediaFor(article),
      embedded = article ? embeddedContext(article).embedded : [],
      postType =
        globalThis.ReplyPreferences?.classifyType?.({
          text,
          mediaCount: media.mediaCount,
          mediaKind: media.mediaKind,
          mediaUrls: media.mediaUrls,
          embedded,
        }) || "other";
    let language = "";
    try {
      language = scriptLanguage(replyText, "") || "";
    } catch {}
    return { type: postType, language: String(language).split("-")[0], mediaKind: media.mediaKind };
  }
  async function rememberManualReply(editor, submittedText = "", submittedContext = null) {
    if (!editor || modelFilledEditors.has(editor) || !manuallyEditedEditors.has(editor)) return;
    const draft = manualReplyDrafts.get(editor),
      text = String(submittedText || draft?.text || editor.innerText || editor.textContent || "")
        .replace(/\s+/gu, " ")
        .trim();
    if (Array.from(text).length < 2) return;
    const context = submittedContext || draft?.context || replyContextType(editor, text),
      fresh = await safeGet(["replyStyleCorpus"]);
    if (!fresh || context.type === "other") return;
    const corpus = Array.isArray(fresh.replyStyleCorpus) ? fresh.replyStyleCorpus : [],
      sample = {
        type: context.type,
        language: context.language,
        mediaKind: context.mediaKind,
        reply: Array.from(text).slice(0, 180).join(""),
        createdAt: Date.now(),
      },
      normalized = sample.reply.toLocaleLowerCase(),
      unique = corpus.filter(
        (item) =>
          !(
            item?.type === sample.type &&
            item?.language === sample.language &&
            String(item?.reply || "")
              .trim()
              .toLocaleLowerCase() === normalized
          ),
      );
    unique.push(sample);
    await safeSet({ replyStyleCorpus: unique.slice(-1000) });
    manuallyEditedEditors.delete(editor);
    modelFilledEditors.delete(editor);
    manualReplyDrafts.delete(editor);
  }
  const saveSubmittedManualReply = (editor) => {
    if (!editor || modelFilledEditors.has(editor) || !manuallyEditedEditors.has(editor)) return;
    const draft = manualReplyDrafts.get(editor),
      text = String(draft?.text || editor.innerText || editor.textContent || "").trim(),
      context = draft?.context || replyContextType(editor, text);
    // Snapshot synchronously: X clears/unmounts its composer immediately after sending.
    rememberManualReply(editor, text, context).catch(() => {});
  };
  document.addEventListener(
    "input",
    (event) => {
      if (insertingGeneratedReply) return;
      const candidate = event.target?.closest?.(replyTextareaSelector);
      if (!candidate) return;
      const text = String(candidate.innerText || candidate.textContent || "").trim();
      if (!text) {
        manuallyEditedEditors.delete(candidate);
        modelFilledEditors.delete(candidate);
        manualReplyDrafts.delete(candidate);
      } else if (event.isTrusted) {
        manuallyEditedEditors.add(candidate);
        manualReplyDrafts.set(candidate, { text, context: replyContextType(candidate, text) });
      }
    },
    true,
  );
  document.addEventListener(
    "keydown",
    (event) => {
      if (
        !event.isTrusted ||
        event.key !== "Enter" ||
        event.shiftKey ||
        (!event.ctrlKey && !event.metaKey) ||
        event.isComposing
      )
        return;
      const candidate = replyEditorFrom(event.target);
      if (candidate) {
        if (modelFilledEditors.has(candidate)) {
          clearSubmittedEditorMarker(candidate);
          return;
        }
        saveSubmittedManualReply(candidate);
      }
    },
    true,
  );
  // X opens a post as a history-backed status route. Keep Escape scoped to
  // that route so it always returns to the page the user came from, even when
  // focus is still inside X's reply composer or another input on the post.
  document.addEventListener(
    "keydown",
    (event) => {
      if (
        !event.isTrusted ||
        event.repeat ||
        event.key !== "Escape" ||
        event.isComposing ||
        !/\/status\/\d+(?:\/|$)/i.test(location.pathname)
      )
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
      window.history.back();
    },
    true,
  );
  document.addEventListener(
    "click",
    (event) => {
      const sendButton = event.target.closest?.(replySendButtonSelector);
      if (!sendButton) return;
      const candidate = replyEditorFrom(event.target);
      if (!candidate) return;
      if (modelFilledEditors.has(candidate)) {
        clearSubmittedEditorMarker(candidate);
        return;
      }
      if (!event.isTrusted) return;
      saveSubmittedManualReply(candidate);
    },
    true,
  );
  document.addEventListener(
    "submit",
    (event) => {
      if (!event.isTrusted) return;
      const candidate = event.target?.querySelector?.(replyTextareaSelector);
      if (candidate) saveSubmittedManualReply(candidate);
    },
    true,
  );
  function activate() {
    const e = editor();
    if (e) {
      e.click();
      e.focus();
    }
  }
  function fillOnce(text) {
    const e = editor();
    if (!e) return;
    modelFilledEditors.add(e);
    insertingGeneratedReply = true;
    try {
      activate();
      if ((e.innerText || "").trim()) document.execCommand("selectAll", false);
      const transfer = new DataTransfer();
      transfer.setData("text/plain", text);
      const event = new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: transfer,
      });
      const dispatched = e.dispatchEvent(event);
      if (dispatched && !event.defaultPrevented) document.execCommand("insertText", false, text);
    } finally {
      insertingGeneratedReply = false;
    }
  }
  function fill(text, auto) {
    const targetEditor = editor();
    if (!targetEditor) return;
    fillOnce(text);
    // The feedback runner submits the selected suggestion itself. Its chip
    // click must not also schedule the toolbar's auto-submit, otherwise X can
    // receive two clicks for the same reply and reject the second one as a
    // duplicate comment.
    if (
      auto &&
      globalThis.__assistantFeedbackReplyRunning !== true &&
      globalThis.__assistantAutoFlowRunning !== true
    )
      setTimeout(() => {
        const sendButton = sendButtonForEditor(targetEditor);
        if (sendButton) sendButton.click();
      }, 90);
  }
  async function openMediaPicker(query, kind = "gif") {
    const visible = (e) => {
        const r = e.getBoundingClientRect(),
          s = getComputedStyle(e);
        return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
      },
      label = (e) =>
        `${e.getAttribute("aria-label") || ""} ${e.getAttribute("data-testid") || ""} ${e.textContent || ""}`.toLowerCase(),
      buttons = [...document.querySelectorAll('button,[role="button"]')].filter(visible),
      picker = buttons.find((e) => /(?:gif|media|ảnh|image)/i.test(label(e)));
    if (!picker) throw new Error("Không tìm thấy bộ chọn GIF/ảnh trong ô trả lời.");
    picker.click();
    await new Promise((resolve) => setTimeout(resolve, 350));
    const dialog = document.querySelector('[role="dialog"]') || document.body,
      input = [...dialog.querySelectorAll("input")].find(
        (e) =>
          visible(e) &&
          /(?:search|tìm)/i.test(
            `${e.getAttribute("placeholder") || ""} ${e.getAttribute("aria-label") || ""}`,
          ),
      );
    if (input && query) {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      if (setter) setter.call(input, String(query));
      else input.value = String(query);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          code: "Enter",
          bubbles: true,
        }),
      );
    }
    return { ok: true, kind, query };
  }
  try {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (message?.type === "panelState") {
        const b = document.querySelector(".xra-assistant-fab");
        if (b) b.hidden = !!message.open || b.dataset.edgeHidden === "true";
        sendResponse({ ok: true });
        return false;
      }
      if (message?.type === "usageMode") {
        document.querySelectorAll(".xra-box").forEach((e) => e.remove());
        if (message.mode === "x") safeMount();
        sendResponse({ ok: true });
        return false;
      }
      if (message?.type === "mountAssistant") {
        chrome.storage.local.set({ usageMode: "x" }).then(safeMount);
        sendResponse({ ok: true });
        return false;
      }
      if (message?.type === "readQuotePost") {
        const id = location.pathname.match(/\/status\/(\d+)/)?.[1],
          article = currentArticle(id);
        readQuotePost(article).then(
          (post) =>
            sendResponse({
              ok: !!post,
              post: post ? { ...post, mediaInline: [] } : null,
              error: post ? null : "Không đọc được bài viết để phân tích.",
            }),
          (e) => sendResponse({ ok: false, error: e.message }),
        );
        return true;
      }
      if (message?.type === "openMediaPicker") {
        openMediaPicker(String(message.query || ""), message.kind).then(sendResponse, (e) =>
          sendResponse({ ok: false, error: e.message }),
        );
        return true;
      }
      if (message?.type !== "fillReply") return false;
      try {
        fill(String(message.text || ""), !!message.submit);
        sendResponse({ ok: true });
      } catch (e) {
        sendResponse({ ok: false, error: e.message });
      }
      return false;
    });
  } catch {}
  function mountAssistantButton() {
    if (document.querySelector(".xra-assistant-fab")) return;
    const button = document.createElement("button");
    button.className = "xra-assistant-fab";
    button.title = "Mở X Assistant";
    button.setAttribute("aria-label", "Mở X Assistant");
    button.innerHTML = `<img class="xra-assistant-logo" src="${chrome.runtime.getURL("assets/logo.svg")}" alt="">`;
    let dragging = false,
      moved = false,
      startX = 0,
      startY = 0,
      startLeft = 0,
      startTop = 0;
    const EDGE_HIDE_RATIO = 0.08;
    const shouldHideAtEdge = () => {
      const r = button.getBoundingClientRect(),
        width = Math.max(1, r.width),
        height = Math.max(1, r.height),
        clippedLeft = Math.max(0, -r.left),
        clippedRight = Math.max(0, r.right - window.innerWidth),
        clippedTop = Math.max(0, -r.top),
        clippedBottom = Math.max(0, r.bottom - window.innerHeight);
      return [
        clippedLeft / width,
        clippedRight / width,
        clippedTop / height,
        clippedBottom / height,
      ].some((ratio) => ratio >= EDGE_HIDE_RATIO);
    };
    const clamp = () => {
      const r = button.getBoundingClientRect();
      button.style.left = Math.max(4, Math.min(window.innerWidth - r.width - 4, r.left)) + "px";
      button.style.top = Math.max(4, Math.min(window.innerHeight - r.height - 4, r.top)) + "px";
      button.style.right = "auto";
    };
    button.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      dragging = true;
      moved = false;
      startX = event.clientX;
      startY = event.clientY;
      const r = button.getBoundingClientRect();
      startLeft = r.left;
      startTop = r.top;
      button.setPointerCapture?.(event.pointerId);
      event.preventDefault();
    });
    button.addEventListener("pointermove", (event) => {
      if (!dragging) return;
      const dx = event.clientX - startX,
        dy = event.clientY - startY;
      if (Math.abs(dx) + Math.abs(dy) > 4) moved = true;
      if (moved) {
        button.style.left = startLeft + dx + "px";
        button.style.top = startTop + dy + "px";
        button.style.right = "auto";
      }
    });
    button.addEventListener("pointerup", (event) => {
      if (!dragging) return;
      dragging = false;
      button.releasePointerCapture?.(event.pointerId);
      if (moved) {
        if (shouldHideAtEdge()) {
          button.dataset.edgeHidden = "true";
          button.hidden = true;
        } else {
          clamp();
        }
        event.preventDefault();
      }
    });
    button.onclick = async (event) => {
      if (moved) {
        moved = false;
        event.preventDefault();
        return;
      }
      button.disabled = true;
      try {
        const result = await chrome.runtime.sendMessage({ type: "openPanel" });
        if (!result?.ok) throw new Error(result?.error || "Không mở được side panel.");
        button.hidden = true;
      } catch (error) {
        button.hidden = false;
        button.title = error.message;
      } finally {
        button.disabled = false;
      }
    };
    document.body.append(button);
  }

  function postHeader() {
    const back = document.querySelector('[data-testid="app-bar-back"]');
    if (back) {
      for (let row = back.parentElement; row && row !== document.body; row = row.parentElement) {
        if (row.children.length >= 3 && row.querySelector("h2")) return row;
      }
    }
    const topNav = document.querySelector('[data-testid="TopNavBar"]');
    if (topNav) return topNav;
    const title = [
      ...document.querySelectorAll('header span,header div,[role="banner"] span'),
    ].find((node) => /^(?:Bài đăng|Bai dang|Post|Posts)$/i.test((node.textContent || "").trim()));
    return (
      title?.closest('header,[role="banner"]') || document.querySelector('header,[role="banner"]')
    );
  }
  function placeStickyUser(card, header) {
    const rect = header?.getBoundingClientRect?.();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    card.style.top = `${Math.round(rect.top + rect.height / 2)}px`;
    // X's right-side slot can collapse to a zero-width flex item. Anchor the
    // chip to the viewport edge instead of that unstable child rectangle.
    card.style.right = `${Math.max(12, Math.round(innerWidth * 0.055))}px`;
    card.style.left = "auto";
  }
  function updateStickyUser() {
    let card = document.querySelector(".xra-sticky-user");
    const id = location.pathname.match(/\/status\/(\d+)/)?.[1],
      article = articleFor(id),
      identity = article?.querySelector('[data-testid="User-Name"]'),
      header = postHeader(),
      identityRect = identity?.getBoundingClientRect?.(),
      headerRect = header?.getBoundingClientRect?.();
    if (
      !identity ||
      !header ||
      !identityRect ||
      !headerRect ||
      identityRect.bottom > headerRect.bottom
    ) {
      if (card) card.hidden = true;
      return;
    }
    if (!card) {
      card = document.createElement("div");
      card.className = "xra-sticky-user";
    }
    if (card.parentElement !== header) header.append(card);
    const avatar = article.querySelector(
        '[data-testid="Tweet-User-Avatar"] img,div[data-testid="Tweet-User-Avatar"] img',
      ),
      lines = (identity.innerText || "")
        .split("\n")
        .map((x) => x.trim())
        .filter(Boolean);
    card.replaceChildren();
    if (avatar) {
      const img = document.createElement("img");
      img.src = avatar.currentSrc || avatar.src;
      card.append(img);
    }
    const text = document.createElement("span"),
      name = document.createElement("b"),
      handle = document.createElement("small");
    name.textContent = lines.find((x) => !x.startsWith("@")) || lines[0] || "";
    handle.textContent = lines.find((x) => x.startsWith("@")) || "";
    text.append(name, handle);
    card.append(text);
    placeStickyUser(card, header);
    card.hidden = false;
  }
  addEventListener("scroll", () => requestAnimationFrame(updateStickyUser), {
    passive: true,
  });
  addEventListener("resize", () => {
    const card = document.querySelector(".xra-sticky-user"),
      header = postHeader();
    if (card && header && !card.hidden) placeStickyUser(card, header);
  });
  function likePost() {
    if (state.liked) return;
    const article = articleFor(state.postId),
      alreadyLiked =
        !!article?.querySelector('[data-testid="unlike"]') ||
        article?.querySelector('[data-testid="like"]')?.getAttribute("aria-pressed") === "true" ||
        /(?:unlike|đã thích|bỏ thích)/iu.test(
          article
            ?.querySelector('[data-testid="like"],[data-testid="unlike"]')
            ?.getAttribute("aria-label") || "",
        ),
      b = article?.querySelector('[data-testid="like"]');
    if (alreadyLiked) {
      state.liked = true;
      return;
    }
    if (b) {
      b.click();
      state.liked = true;
    }
  }
  const normalizeRepostTopic = (value) =>
    String(value || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/gu, "")
      .replace(/đ/gu, "d")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}+#.-]+/gu, " ")
      .replace(/\s+/gu, " ")
      .trim();
  async function repostManualPostIfEligible(postId, topic, targetKind = "post") {
    if (globalThis.__assistantAutoFlowRunning === true || !topic) return;
    if (targetKind !== "post" && !postId) return;
    const settings = await safeGet([
      "autoRepost",
      "autoRepostMaxPerHour",
      "autoRepostHistory",
      "autoRepostTopics",
      "autoRepostAllowedAuthors",
    ]);
    if (settings?.autoRepost !== true) return;
    const topics = Array.isArray(settings.autoRepostTopics)
      ? settings.autoRepostTopics.map((value) => String(value || "").trim()).filter(Boolean)
      : ["Ăn uống", "Đồ ăn", "Kinh tế", "Đời sống thường ngày", "Chào buổi sáng"];
    const normalizedTopic = normalizeRepostTopic(topic);
    const matchesTopic = topics.some((entry) => {
      const normalizedEntry = normalizeRepostTopic(entry);
      const aliases =
        normalizedEntry === "crypto"
          ? [
              "crypto",
              "tien ma hoa",
              "tien dien tu",
              "bitcoin",
              "ethereum",
              "blockchain",
              "altcoin",
              "token",
              "defi",
              "web3",
              "nft",
            ]
          : normalizedEntry === "nhay cam"
            ? ["nhay cam", "tinh duc", "bao luc", "tu hai", "ma tuy", "thu ghet", "18+"]
            : [normalizedEntry];
      return aliases.some(
        (alias) => alias && normalizedTopic.includes(normalizeRepostTopic(alias)),
      );
    });
    if (!matchesTopic) return;

    const article = articleFor(postId);
    if (!article) return;
    const allowedAuthors = Array.isArray(settings.autoRepostAllowedAuthors)
      ? settings.autoRepostAllowedAuthors
          .map((value) =>
            String(value || "")
              .trim()
              .replace(/^@/u, "")
              .toLowerCase(),
          )
          .filter((handle) => /^[a-z0-9_]{1,15}$/u.test(handle))
      : [];
    if (allowedAuthors.length) {
      const permalink = ownPermalink(article)?.href || "",
        author = permalink.match(/\/([^/]+)\/status\//u)?.[1]?.toLowerCase();
      if (!author || !allowedAuthors.includes(author)) return;
    }
    const repostState = article.querySelector(
      '[data-testid="retweet"],[data-testid="repost"],[data-testid="unretweet"],[data-testid="unrepost"]',
    );
    const alreadyReposted =
      !!article.querySelector('[data-testid="unretweet"],[data-testid="unrepost"]') ||
      /(?:undo repost|undo retweet|đã đăng lại|bỏ đăng lại|huỷ đăng lại)/iu.test(
        repostState?.getAttribute("aria-label") || "",
      );
    if (alreadyReposted) return;
    const maxPerHour = Math.max(1, Math.min(100, Number(settings.autoRepostMaxPerHour) || 10)),
      now = Date.now(),
      history = (Array.isArray(settings.autoRepostHistory) ? settings.autoRepostHistory : [])
        .map(Number)
        .filter((timestamp) => Number.isFinite(timestamp) && timestamp > now - 3_600_000);
    if (history.length >= maxPerHour) return;
    const repostButton = article.querySelector('[data-testid="retweet"],[data-testid="repost"]');
    if (!repostButton) return;
    repostButton.click();
    let confirmButton = null;
    for (let attempt = 0; attempt < 20; attempt++) {
      confirmButton =
        document.querySelector('[data-testid="retweetConfirm"],[data-testid="repostConfirm"]') ||
        [...document.querySelectorAll('[role="menuitem"],[role="dialog"] button')].find(
          (candidate) =>
            /^(?:repost|retweet|đăng lại)$/iu.test(
              String(
                candidate.innerText ||
                  candidate.textContent ||
                  candidate.getAttribute("aria-label") ||
                  "",
              )
                .replace(/\s+/gu, " ")
                .trim(),
            ),
        );
      if (confirmButton) break;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    if (!confirmButton) {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      return;
    }
    confirmButton.click();
    for (let attempt = 0; attempt < 10; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 150));
      const current = article.querySelector('[data-testid="unretweet"],[data-testid="unrepost"]');
      if (current) {
        history.push(now);
        await chrome.storage.local.set({ autoRepostHistory: history.slice(-100) }).catch(() => {});
        break;
      }
    }
    // The interaction panel refreshes this state whenever it opens.
  }
  function appendReplyQualityText(target, value, issues) {
    const text = String(value || ""),
      phrases = [...new Set((Array.isArray(issues) ? issues : []).map((x) => String(x).trim()))]
        .filter(Boolean)
        .sort((a, b) => b.length - a.length);
    if (!phrases.length) {
      target.textContent = text;
      return;
    }
    const escaped = phrases.map((phrase) =>
      [...phrase]
        .map((character) => {
          const special = ".^$|?*+()[]{}";
          return special.includes(character) ? "\\" + character : character;
        })
        .join(""),
    );
    const matcher = new RegExp(escaped.join("|"), "giu");
    let cursor = 0;
    for (const match of text.matchAll(matcher)) {
      target.append(document.createTextNode(text.slice(cursor, match.index)));
      const highlight = document.createElement("mark");
      highlight.className = "reply-quality-highlight";
      highlight.textContent = match[0];
      highlight.title = "Cụm sáo bị đánh dấu; điểm phù hợp đã giảm.";
      target.append(highlight);
      cursor = match.index + match[0].length;
    }
    target.append(document.createTextNode(text.slice(cursor)));
  }
  function render(box) {
    const results = box.querySelector(".xra-results");
    results.replaceChildren();
    if (!state.replies.length) return;
    state.replies.sort((a, b) => (b.relevance_score || 0) - (a.relevance_score || 0));
    const picks = document.createElement("div");
    picks.className = "xra-pick";
    state.replies.forEach((item, i) => {
      const wrap = document.createElement("div");
      wrap.className = "xra-suggestion-wrap";
      wrap.dataset.relevanceScore = Number.isFinite(item.relevance_score)
        ? String(item.relevance_score)
        : "";
      const issues = Array.isArray(item.quality_issues) ? item.quality_issues : [];
      if (issues.length) wrap.classList.add("quality-flagged");
      const b = document.createElement("button");
      b.className = "xra-chip";
      b.classList.toggle("selected", state.selected === i);
      const row = document.createElement("span"),
        t = document.createElement("span"),
        score = document.createElement("span");
      row.className = "xra-chip-main";
      appendReplyQualityText(t, item.reply, issues);
      score.className = "xra-relevance";
      if (issues.length) {
        score.classList.add("quality-low");
        score.title = "Điểm phù hợp đã giảm do có cụm từ sáo cần cân nhắc.";
      }
      score.textContent = Number.isFinite(item.relevance_score) ? `${item.relevance_score}%` : "";
      row.append(t, score);
      b.append(row);
      const translation = typeof item.translation_vi === "string" ? item.translation_vi.trim() : "";
      if (translation && !/^null$/iu.test(translation)) {
        const s = document.createElement("small");
        s.className = "xra-translation";
        s.textContent = translation;
        b.append(s);
      }
      b.onclick = () => {
        state.selected = i;
        fill(item.reply, box.querySelector(".xra-auto-reply").classList.contains("active"));
        render(box);
      };
      wrap.append(b);
      if (item.media_suggestion?.query) {
        const media = document.createElement("button");
        media.type = "button";
        media.className = "xra-media-suggestion";
        media.textContent = `${item.media_suggestion.kind === "gif" ? "GIF" : "Ảnh/meme"} · ${item.media_suggestion.query}`;
        media.title = item.media_suggestion.reason || "Mở bộ chọn media với gợi ý này";
        media.onclick = (event) => {
          event.preventDefault();
          event.stopPropagation();
          openMediaPicker(item.media_suggestion.query, item.media_suggestion.kind).catch(
            (error) => {
              media.title = error.message;
            },
          );
        };
        wrap.append(media);
      }
      picks.append(wrap);
    });
    results.append(picks);
    if (Number.isFinite(state.elapsedMs)) {
      const timing = document.createElement("small");
      timing.className = "xra-generation-time";
      timing.textContent =
        new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 }).format(
          state.elapsedMs / 1000,
        ) + " giây";
      timing.title = "Thời gian đọc bài và nhận đầy đủ gợi ý, gồm bản dịch nếu cần";
      results.append(timing);
    }
  }
  async function mount() {
    if (invalid || mounting) return;
    mounting = true;
    const saved = await safeGet([
      "autoReply",
      "autoSuggest",
      "autoLike",
      "autoRepost",
      "autoRepostMaxPerHour",
      "autoRepostTopics",
      "replyEnterToSend",
      "usageMode",
      "replyCount",
      "fastReplyMode",
      "replyMediaSuggestions",
      "styleMinWords",
      "styleMaxWords",
    ]);
    if (!saved) {
      mounting = false;
      return;
    }
    // Never mount or activate reply UI inside X's global composer route. A
    // navigation to /compose/post can be caused by X while opening a post,
    // comment, or reply; letting the assistant click again here creates a
    // compose loop and steals the original target.
    if (/^\/compose\/post(?:\/|$)/i.test(location.pathname)) {
      document.querySelectorAll(".xra-box,.xra-sticky-user").forEach((e) => e.remove());
      mounting = false;
      return;
    }
    if (saved.usageMode === "panel") {
      document.querySelectorAll(".xra-box").forEach((e) => e.remove());
      mounting = false;
      return;
    }
    if (!/^\/[^/]+\/status\/\d+/.test(location.pathname)) {
      document.querySelectorAll(".xra-box").forEach((e) => e.remove());
      mounting = false;
      return;
    }
    const existing = document.querySelector(".xra-box"),
      currentId = location.pathname.match(/\/status\/(\d+)/)?.[1];
    if (existing && existing.dataset.postId !== currentId) existing.remove();
    else if (existing) {
      // X can replace the native editor immediately after a successful reply
      // while keeping the Assistant card mounted. Re-bind only the card host;
      // leave the native toolbar entirely under X's control.
      // X replaces the editor subtree after a submit. Re-bind the existing
      // Assistant card to the new editor before positioning the checkbox;
      // otherwise the old closure falls back to the first send button on the
      // page and can place the controls in a different composer.
      existing.__assistantRefreshComposer?.(editor());
      mounting = false;
      return;
    }
    if (saved.autoSuggest && globalThis.__assistantAutoFlowRunning !== true)
      globalThis.XReplyMedia?.prime(currentArticle(currentId), !!saved.fastReplyMode);
    let e = editor();
    if (!e) {
      const id = location.pathname.match(/\/status\/(\d+)/)?.[1],
        reply = articleFor(id)?.querySelector('[data-testid="reply"]');
      // Opening the native Reply button is only part of an explicitly
      // enabled automatic run. Normal navigation must not activate the
      // Reply tab/editor by itself.
      if (
        globalThis.__assistantAutoFlowRunning === true &&
        reply &&
        !reply.dataset.assistantOpened
      ) {
        reply.dataset.assistantOpened = "1";
        reply.click();
        setTimeout(safeMount, 250);
      }
      mounting = false;
      return;
    }
    const post = targetPost();
    if (post?.postId !== state.postId)
      state = {
        postId: post?.postId || null,
        primaryPostId: post?.primaryPostId || (post?.targetKind === "post" ? post.postId : null),
        targetKind: post?.targetKind || "post",
        replies: [],
        replyHistory: [],
        topic: "",
        autoSkipTopics: [],
        selected: null,
        generated: false,
        liked: false,
      };
    activate();
    const composerHost = () =>
        e?.closest('[data-testid="tweetTextarea_0_label"]')?.parentElement?.parentElement ||
        e?.parentElement ||
        null,
      box = document.createElement("div");
    box.className = "xra-box";
    box.dataset.postId = post?.postId || "";
    box.dataset.primaryPostId =
      post?.primaryPostId || (post?.targetKind === "post" ? post.postId : "");
    box.dataset.targetKind = post?.targetKind || "post";
    box.dataset.replyTopic = "";
    box.dataset.autoSkipTopics = "";
    const icon = (name) => globalThis.AssistantIcons?.svg(name) || "";
    box.innerHTML = `<div class="xra-tools"><span class="xra-spacer"></span><div class="xra-tools-group xra-tools-left"><button class="xra-button xra-generate" title="Tạo gợi ý"><span class="ai-icon" aria-hidden="true"></span></button><button class="xra-button xra-sync" title="Tạo lại">${icon("refresh")}</button></div><div class="xra-tools-group xra-tools-right"><div class="xra-word-range" data-enabled="false" title="Bật để dùng độ dài riêng cho ô trả lời này"><button type="button" class="xra-word-range-toggle" role="checkbox" aria-checked="false" aria-label="Dùng độ dài riêng cho ô trả lời này"></button><input class="xra-word-range-min" type="number" min="1" max="100" aria-label="Số từ tối thiểu"><span class="xra-word-range-arrow" aria-hidden="true">→</span><input class="xra-word-range-max" type="number" min="1" max="100" aria-label="Số từ tối đa"><span class="xra-word-range-unit">từ</span></div><div class="xra-count-wrap"><button class="xra-count" title="Số lượng gợi ý">2</button><div class="xra-count-menu" hidden></div></div><button class="xra-button xra-settings" title="Cài đặt tự động">${icon("setting")}</button></div><div class="xra-tools-group xra-tools-hidden"><button class="xra-button xra-auto-suggest" title="Tự gợi ý khi mở bài">${icon("sparkles")}</button><button class="xra-button xra-auto-like" title="Tự like khi mở bài">${icon("heart")}</button><button class="xra-button xra-auto-reply" title="Tự đăng khi chọn gợi ý">${icon("send")}</button></div></div><div class="xra-results"></div>`;
    const tools = box.querySelector(".xra-tools");
    const generate = box.querySelector(".xra-generate"),
      sync = box.querySelector(".xra-sync");
    sync.innerHTML = icon("refresh");
    let run,
      running = false,
      pending = false;
    const pairIcon = (selector, name) => {
      const button = box.querySelector(selector),
        outline = button.querySelector("svg"),
        host = document.createElement("span");
      outline.classList.add("xra-icon-outline");
      host.innerHTML = icon(name);
      const filled = host.firstElementChild;
      filled?.classList.add("xra-icon-filled");
      if (filled) button.append(filled);
    };
    pairIcon(".xra-auto-suggest", "sparkles");
    pairIcon(".xra-auto-like", "heart");
    pairIcon(".xra-auto-reply", "send");
    let replyCount = Math.min(10, Math.max(1, Number(saved.replyCount) || 2));
    const countButton = box.querySelector(".xra-count"),
      countMenu = box.querySelector(".xra-count-menu"),
      wordRange = box.querySelector(".xra-word-range"),
      wordRangeToggle = box.querySelector(".xra-word-range-toggle"),
      wordRangeMin = box.querySelector(".xra-word-range-min"),
      wordRangeMax = box.querySelector(".xra-word-range-max");
    const setWordRangeEnabled = (enabled) => {
      wordRange.dataset.enabled = String(enabled);
      wordRangeToggle.setAttribute("aria-checked", String(enabled));
    };
    const normalizeWordRange = (changed) => {
      let min = Math.min(100, Math.max(1, Number(wordRangeMin.value) || 1));
      let max = Math.min(100, Math.max(1, Number(wordRangeMax.value) || min));
      if (max < min) {
        if (changed === wordRangeMin) max = min;
        else min = max;
      }
      wordRangeMin.value = String(min);
      wordRangeMax.value = String(max);
    };
    wordRangeMin.value = String(Math.min(100, Math.max(1, Number(saved.styleMinWords) || 6)));
    wordRangeMax.value = String(
      Math.min(100, Math.max(Number(wordRangeMin.value), Number(saved.styleMaxWords) || 10)),
    );
    wordRangeToggle.onclick = () => setWordRangeEnabled(wordRange.dataset.enabled !== "true");
    for (const input of [wordRangeMin, wordRangeMax]) {
      input.addEventListener("click", (event) => event.stopPropagation());
      input.addEventListener("change", () => normalizeWordRange(input));
      input.addEventListener("keydown", (event) => event.stopPropagation());
    }
    countButton.textContent = replyCount;
    for (let i = 1; i <= 10; i++) {
      const button = document.createElement("button");
      button.textContent = i;
      button.onclick = () => {
        replyCount = i;
        countButton.textContent = i;
        countMenu.hidden = true;
        chrome.storage.local.set({ replyCount: i }).catch(() => {});
      };
      countMenu.append(button);
    }
    countButton.onclick = () => {
      countMenu.hidden = !countMenu.hidden;
    };
    const toggle = (button, key, value) => {
      button.dataset.assistantSettingKey = key;
      button.dataset.savedEnabled = String(!!value);
      button.classList.toggle("active", !!value && !autoFlowMutedSetting(key));
      button.setAttribute("aria-pressed", String(!!value && !autoFlowMutedSetting(key)));
      button.disabled = false;
      button.onclick = () => {
        const next = !button.classList.contains("active");
        button.dataset.savedEnabled = String(next);
        button.classList.toggle("active", next);
        button.setAttribute("aria-pressed", String(next));
        try {
          chrome.storage.local.set({ [key]: next }).catch(() => {});
        } catch {}
        if (key === "autoLike" && next) likePost();
        if (key === "autoRepost" && next && !globalThis.__assistantAutoFlowRunning) {
          if (state.topic)
            repostManualPostIfEligible(
              box.dataset.primaryPostId,
              state.topic,
              box.dataset.targetKind,
            );
          else if (!state.generated) run(false);
        }
        if (
          key === "autoSuggest" &&
          next &&
          !globalThis.__assistantAutoFlowRunning &&
          !state.generated
        )
          run(false);
      };
    };
    toggle(box.querySelector(".xra-auto-reply"), "autoReply", !!saved.autoReply);
    toggle(box.querySelector(".xra-auto-suggest"), "autoSuggest", !!saved.autoSuggest);
    toggle(box.querySelector(".xra-auto-like"), "autoLike", !!saved.autoLike);
    const gear = box.querySelector(".xra-settings") || document.createElement("button");
    gear.className = "xra-button xra-settings";
    gear.title = "Cài đặt tự động";
    gear.innerHTML = icon("setting");
    if (!gear.parentElement) tools.querySelector(".xra-tools-right")?.append(gear);
    const autoPanel = document.createElement("div");
    autoPanel.className = "xra-auto-panel";
    autoPanel.hidden = true;
    autoPanel.innerHTML =
      '<label><span><b>Tự động tạo gợi ý khi mở bài đăng</b></span><input type="checkbox" data-key="autoSuggest"></label>' +
      '<label><span><b>Tự thả like</b></span><input type="checkbox" data-key="autoLike"></label>' +
      '<label><span><b>Tự repost</b></span><input type="checkbox" data-key="autoRepost"></label>' +
      '<div class="xra-repost-options"><label class="xra-repost-limit"><span>Giới hạn repost:</span><input type="number" min="1" max="100" step="1" data-auto-repost-limit aria-label="Số repost tối đa mỗi giờ"> <span>repost/giờ</span></label><div class="xra-repost-topic-area"><b>Chủ đề cần repost</b><div class="xra-repost-token-box"><div class="xra-repost-tokens"></div><input type="text" data-auto-repost-topic-input placeholder="Nhập chủ đề rồi nhấn Enter" aria-label="Nhập chủ đề repost"></div><div class="xra-repost-quick-topics" aria-label="Chủ đề thêm nhanh"></div></div></div>' +
      '<label><span><b>Tự bấm trả lời sau khi chọn gợi ý</b></span><input type="checkbox" data-key="autoReply"></label>' +
      '<label><span><b>Nhấn Enter để trả lời</b></span><input type="checkbox" data-key="replyEnterToSend"></label>' +
      '<label><span><b>Gợi ý GIF/ảnh</b><small>Đề xuất media khi phù hợp</small></span><input type="checkbox" data-key="replyMediaSuggestions"></label>';
    box.querySelector(".xra-results").before(autoPanel);
    const interactionStatus = document.createElement("div");
    interactionStatus.className = "xra-interaction-status";
    interactionStatus.setAttribute("role", "status");
    interactionStatus.setAttribute("aria-live", "polite");
    interactionStatus.innerHTML =
      "<span data-interaction-repost>Repost: đang kiểm tra</span><span data-interaction-reply>Trả lời: đang kiểm tra</span><span data-interaction-like>Like: đang kiểm tra</span><span data-interaction-topic></span>";
    box.insertBefore(interactionStatus, tools);
    const repostStatusNode = interactionStatus.querySelector("[data-interaction-repost]");
    repostStatusNode.title = "Nhấp đúp để đăng lại bài này ngay";
    repostStatusNode.setAttribute("aria-label", "Repost. Nhấp đúp để đăng lại bài này ngay.");
    let explicitRepostInProgress = false;
    const updateInteractionStatus = () => {
      const id = String(box.dataset.postId || ""),
        article = articleFor(id),
        primaryArticle = articleFor(String(box.dataset.primaryPostId || "")),
        likeButton = article?.querySelector('[data-testid="like"],[data-testid="unlike"]'),
        primaryRepostButton = primaryArticle?.querySelector(
          '[data-testid="retweet"],[data-testid="repost"],[data-testid="unretweet"],[data-testid="unrepost"]',
        ),
        liked =
          !!article?.querySelector('[data-testid="unlike"]') ||
          likeButton?.getAttribute("aria-pressed") === "true" ||
          /(?:unlike|đã thích|bỏ thích)/iu.test(likeButton?.getAttribute("aria-label") || ""),
        reposted =
          !!primaryArticle?.querySelector('[data-testid="unretweet"],[data-testid="unrepost"]') ||
          /(?:undo repost|undo retweet|đã đăng lại|bỏ đăng lại|huỷ đăng lại)/iu.test(
            primaryRepostButton?.getAttribute("aria-label") || "",
          ),
        profileLink = document.querySelector('[data-testid="AppTabBar_Profile_Link"]'),
        viewer = String(
          profileLink?.getAttribute("href") ||
            document
              .querySelector('[data-testid^="UserAvatar-Container-"]')
              ?.getAttribute("data-testid")
              ?.replace("UserAvatar-Container-", "") ||
            "",
        )
          .replace(/^\/+|\/+$/gu, "")
          .split(/[/?#]/u)[0]
          .toLowerCase(),
        articles = [...document.querySelectorAll('article[data-testid="tweet"]')],
        targetIndex = articles.indexOf(article),
        replied =
          !!viewer &&
          targetIndex >= 0 &&
          articles.slice(targetIndex + 1).some((replyArticle) => {
            const href = replyArticle
              .querySelector('[data-testid="User-Name"] a[href^="/"]')
              ?.getAttribute("href");
            return (
              String(href || "")
                .replace(/^\/+|\/+$/gu, "")
                .split(/[/?#]/u)[0]
                .toLowerCase() === viewer
            );
          });
      const setStatus = (selector, label, value) => {
        const node = interactionStatus.querySelector(selector);
        node.textContent = value === null ? `${label}: đang kiểm tra` : label;
        node.dataset.complete = value === null ? "unknown" : String(value);
      };
      setStatus("[data-interaction-repost]", "Repost", primaryArticle ? reposted : null);
      setStatus("[data-interaction-reply]", "Trả lời", viewer && article ? replied : null);
      setStatus("[data-interaction-like]", "Like", article ? liked : null);
      const topic = String(box.dataset.replyTopic || "")
          .replace(/\s+/gu, " ")
          .trim(),
        topicNode = interactionStatus.querySelector("[data-interaction-topic]"),
        normalizedTopic = normalizeRepostTopic(topic),
        configuredTopics = Array.isArray(saved.autoRepostTopics) ? saved.autoRepostTopics : [],
        matchingConfiguredTopic = configuredTopics.find((value) => {
          const normalizedValue = normalizeRepostTopic(value);
          return normalizedValue && normalizedTopic.includes(normalizedValue);
        }),
        shortTopic = String(matchingConfiguredTopic || topic)
          .split(/[.;!?。！？|]/u)[0]
          .trim()
          .slice(0, 42),
        normalizedDisplayTopic = normalizeRepostTopic(matchingConfiguredTopic || shortTopic),
        displayTopic =
          /(?:^| )(?:am thuc|an uong|do an|mon an|thuc an|food|meal|restaurant|cooking|bap|ngo|bun|pho|banh|com|mi|chao|xoi|lau|nuong|an vat|hai san)(?: |$)/u.test(
            normalizedDisplayTopic,
          )
            ? "Ẩm thực | Ăn uống"
            : /(?:^| )(?:do uong|thuc uong|nuoc uong|beverage|drink|drinks|soda|ca phe|cafe|coffee|tra sua|milk tea|nuoc ep|juice)(?: |$)/u.test(
                  normalizedDisplayTopic,
                )
              ? "Đồ uống"
              : shortTopic,
        topicLabel = displayTopic ? `Chủ đề: ${displayTopic}` : "";
      topicNode.textContent = topicLabel;
      topicNode.title = topicLabel;
    };
    repostStatusNode.addEventListener("dblclick", async (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (explicitRepostInProgress || globalThis.__assistantAutoFlowRunning === true) return;
      const id = String(
          box.dataset.primaryPostId ||
            (box.dataset.targetKind === "post" ? box.dataset.postId : ""),
        ),
        article = articleFor(id),
        repostButton = article?.querySelector(
          '[data-testid="retweet"],[data-testid="repost"],[data-testid="unretweet"],[data-testid="unrepost"]',
        ),
        alreadyReposted =
          !!article?.querySelector('[data-testid="unretweet"],[data-testid="unrepost"]') ||
          /(?:undo repost|undo retweet|đã đăng lại|bỏ đăng lại|huỷ đăng lại)/iu.test(
            repostButton?.getAttribute("aria-label") || "",
          );
      if (!article || !repostButton || alreadyReposted) {
        updateInteractionStatus();
        return;
      }
      explicitRepostInProgress = true;
      repostStatusNode.title = "Đang đăng lại…";
      try {
        repostButton.click();
        let confirmButton = null;
        for (let attempt = 0; attempt < 20; attempt++) {
          confirmButton =
            document.querySelector(
              '[data-testid="retweetConfirm"],[data-testid="repostConfirm"]',
            ) ||
            [...document.querySelectorAll('[role="menuitem"],[role="dialog"] button')].find(
              (candidate) =>
                /^(?:repost|retweet|đăng lại)$/iu.test(
                  String(
                    candidate.innerText ||
                      candidate.textContent ||
                      candidate.getAttribute("aria-label") ||
                      "",
                  )
                    .replace(/\s+/gu, " ")
                    .trim(),
                ),
            );
          if (confirmButton) break;
          await new Promise((resolve) => setTimeout(resolve, 150));
        }
        if (!confirmButton) {
          document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
          return;
        }
        confirmButton.click();
        for (let attempt = 0; attempt < 16; attempt++) {
          await new Promise((resolve) => setTimeout(resolve, 200));
          const current = article.querySelector(
            '[data-testid="unretweet"],[data-testid="unrepost"]',
          );
          if (current) break;
        }
      } catch (error) {
        console.error("[X Reply Assistant] Double-click repost failed", error);
      } finally {
        explicitRepostInProgress = false;
        repostStatusNode.title = "Nhấp đúp để đăng lại bài này ngay";
        updateInteractionStatus();
      }
    });
    updateInteractionStatus();
    const interactionArticle = articleFor(String(box.dataset.postId || ""));
    if (interactionArticle && typeof MutationObserver === "function") {
      const interactionObserver = new MutationObserver(updateInteractionStatus);
      interactionObserver.observe(interactionArticle, {
        attributes: true,
        attributeFilter: ["aria-label", "aria-pressed", "data-testid"],
        childList: true,
        subtree: true,
      });
      const disconnectInteractionObserver = () => {
        if (box.isConnected) return;
        interactionObserver.disconnect();
        document.removeEventListener("assistant-auto-flow-state", disconnectInteractionObserver);
      };
      document.addEventListener("assistant-auto-flow-state", disconnectInteractionObserver);
    }
    for (const input of autoPanel.querySelectorAll('input[type="checkbox"][data-key]')) {
      input.dataset.savedEnabled = String(!!saved[input.dataset.key]);
      input.checked = !!saved[input.dataset.key] && !autoFlowMutedSetting(input.dataset.key);
      input.disabled = false;
      input.onchange = () => {
        const key = input.dataset.key,
          value = input.checked;
        input.dataset.savedEnabled = String(value);
        chrome.storage.local.set({ [key]: value }).catch(() => {});
        box
          .querySelector(`.xra-${key.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase())}`)
          ?.classList.toggle("active", value);
        if (key === "autoLike" && value) likePost();
        if (key === "autoRepost" && value && !globalThis.__assistantAutoFlowRunning) {
          if (state.topic)
            repostManualPostIfEligible(
              box.dataset.primaryPostId,
              state.topic,
              box.dataset.targetKind,
            );
          else if (!state.generated) run(false);
        }
        if (
          key === "autoSuggest" &&
          value &&
          !globalThis.__assistantAutoFlowRunning &&
          !state.generated
        )
          run(false);
      };
    }
    const repostLimitInput = autoPanel.querySelector("[data-auto-repost-limit]"),
      repostTopicInput = autoPanel.querySelector("[data-auto-repost-topic-input]"),
      repostTokenList = autoPanel.querySelector(".xra-repost-tokens"),
      repostQuickTopics = autoPanel.querySelector(".xra-repost-quick-topics");
    const normalizedRepostTopics = (values) => {
      const seen = new Set();
      return (Array.isArray(values) ? values : [])
        .flatMap((value) => {
          const label = String(value || "")
            .replace(/\s*\/\s*/gu, " | ")
            .replace(/\s+/gu, " ")
            .trim();
          return label.split(/\s*\|\s*/u).map((topic) => topic.trim().slice(0, 60));
        })
        .filter((value) => {
          const key = value.toLocaleLowerCase();
          if (!value || seen.has(key) || seen.size >= 30) return false;
          seen.add(key);
          return true;
        });
    };
    let repostTopics = normalizedRepostTopics(
      Array.isArray(saved.autoRepostTopics)
        ? saved.autoRepostTopics
        : ["Ăn uống", "Đồ ăn", "Kinh tế", "Đời sống thường ngày", "Chào buổi sáng"],
    );
    if (
      Array.isArray(saved.autoRepostTopics) &&
      JSON.stringify(repostTopics) !== JSON.stringify(saved.autoRepostTopics)
    )
      chrome.storage.local.set({ autoRepostTopics: repostTopics }).catch(() => {});
    const previousDefaultTopics = ["Ăn uống", "Đồ ăn", "Kinh tế", "Đời sống thường ngày"];
    if (
      Array.isArray(saved.autoRepostTopics) &&
      previousDefaultTopics.every((topic) =>
        repostTopics.some((value) => normalizeRepostTopic(value) === normalizeRepostTopic(topic)),
      ) &&
      !repostTopics.some((value) => normalizeRepostTopic(value) === "chao buoi sang")
    ) {
      repostTopics = normalizedRepostTopics([...repostTopics, "Chào buổi sáng"]);
      chrome.storage.local.set({ autoRepostTopics: repostTopics }).catch(() => {});
    }
    repostLimitInput.value = String(
      Math.max(1, Math.min(100, Number(saved.autoRepostMaxPerHour) || 10)),
    );
    const renderRepostTopics = () => {
      repostTokenList.replaceChildren();
      for (const topic of repostTopics) {
        const chip = document.createElement("span"),
          remove = document.createElement("button");
        chip.className = "xra-repost-token";
        chip.append(document.createTextNode(topic));
        remove.type = "button";
        remove.textContent = "×";
        remove.title = `Xóa chủ đề ${topic}`;
        remove.setAttribute("aria-label", `Xóa chủ đề ${topic}`);
        remove.onclick = () => {
          repostTopics = repostTopics.filter((value) => value !== topic);
          chrome.storage.local.set({ autoRepostTopics: repostTopics }).catch(() => {});
          renderRepostTopics();
          renderQuickTopics();
        };
        chip.append(remove);
        repostTokenList.append(chip);
      }
    };
    const quickTopicLabels = [
      "Chào buổi sáng",
      "Ẩm thực",
      "Ăn uống",
      "Đồ ăn",
      "Đồ uống",
      "Tập luyện",
      "Thể thao",
      "Đời sống",
      "Kinh tế",
      "Crypto",
      "Công nghệ",
      "Du lịch",
      "Giải trí",
      "Thú cưng",
    ];
    const renderQuickTopics = () => {
      repostQuickTopics.replaceChildren();
      for (const topic of quickTopicLabels) {
        const button = document.createElement("button"),
          exists = repostTopics.some((value) => {
            const normalized = normalizeRepostTopic(value),
              quick = normalizeRepostTopic(topic);
            return normalized === quick;
          });
        button.type = "button";
        button.className = "xra-repost-quick-topic";
        button.textContent = topic;
        button.setAttribute("aria-pressed", String(exists));
        button.disabled = exists;
        button.onclick = () => {
          repostTopics = normalizedRepostTopics([...repostTopics, topic]);
          chrome.storage.local.set({ autoRepostTopics: repostTopics }).catch(() => {});
          renderRepostTopics();
          renderQuickTopics();
        };
        repostQuickTopics.append(button);
      }
    };
    renderRepostTopics();
    renderQuickTopics();
    repostLimitInput.addEventListener("change", () => {
      const limit = Math.max(1, Math.min(100, Math.trunc(Number(repostLimitInput.value) || 10)));
      repostLimitInput.value = String(limit);
      chrome.storage.local.set({ autoRepostMaxPerHour: limit }).catch(() => {});
    });
    repostTopicInput.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      const topic = repostTopicInput.value.replace(/\s+/gu, " ").trim().slice(0, 60);
      if (!topic) return;
      repostTopics = normalizedRepostTopics([...repostTopics, topic]);
      repostTopicInput.value = "";
      chrome.storage.local.set({ autoRepostTopics: repostTopics }).catch(() => {});
      renderRepostTopics();
      renderQuickTopics();
    });
    gear.onclick = () => {
      autoPanel.hidden = !autoPanel.hidden;
      gear.classList.toggle("active", !autoPanel.hidden);
      if (!autoPanel.hidden) updateInteractionStatus();
    };
    let remountBox = null;
    const enterReplyInput = autoPanel.querySelector('input[data-key="replyEnterToSend"]');
    let boundEditor = null;
    const onEditorKeydown = (event) => {
      if (
        !box.isConnected ||
        event.key !== "Enter" ||
        event.shiftKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.isComposing ||
        !enterReplyInput.checked
      )
        return;
      const targetEditor = event.target?.closest?.(replyTextareaSelector);
      if (!targetEditor || targetEditor !== boundEditor) return;
      const sendButton = sendButtonForEditor(targetEditor);
      if (!sendButton || sendButton.disabled || sendButton.getAttribute("aria-disabled") === "true")
        return;
      event.preventDefault();
      event.stopPropagation();
      setTimeout(() => {
        const current = sendButtonForEditor(boundEditor);
        if (current && !current.disabled && current.getAttribute("aria-disabled") !== "true")
          current.click();
      }, 0);
    };
    const bindEditor = (nextEditor) => {
      if (boundEditor === nextEditor) return;
      boundEditor?.removeEventListener("keydown", onEditorKeydown, true);
      boundEditor = nextEditor?.isConnected ? nextEditor : null;
      boundEditor?.addEventListener("keydown", onEditorKeydown, true);
    };
    const rebindEditor = (nextEditor) => {
      if (nextEditor?.isConnected) {
        e = nextEditor;
        bindEditor(nextEditor);
      }
      return e;
    };
    bindEditor(e);
    syncAutoFlowSettingUi();
    run = async (force) => {
      // Auto-flow owns the single generation request for the current post.
      // Other triggers (autoSuggest, style changes, or a second click) must
      // not start a competing request while that flow is active. The auto
      // loop sets this short-lived flag only for its deliberate click.
      if (
        globalThis.__assistantAutoFlowRunning === true &&
        globalThis.__assistantAutoFlowPaused !== true &&
        !globalThis.__assistantAutoFlowRequest
      )
        return;
      if (running) {
        pending = true;
        return;
      }
      const started = performance.now();
      running = true;
      state.generated = true;
      generate.disabled = sync.disabled = true;
      const results = box.querySelector(".xra-results");
      results.classList.remove("xra-error");
      results.innerHTML =
        '<span class="xra-loading"></span><span class="xra-loading-label">Đang viết gợi ý…</span>';
      try {
        const post = await readOriginalPost();
        if (!post) throw new Error("Chưa đọc được bài viết gốc.");
        const draftText =
          manuallyEditedEditors.has(e) && !modelFilledEditors.has(e)
            ? String(e.innerText || e.textContent || "")
                .replace(/\s+/gu, " ")
                .trim()
                .slice(0, 500)
            : "";
        const s = await safeGet([
          "provider",
          "apiKey",
          "apiModel",
          "chatgptModel",
          "geminiKey",
          "geminiKeys",
          "geminiModel",
          "deepseekKey",
          "deepseekModel",
          "styleId",
          "stylePrompt",
          "styleMinWords",
          "styleMaxWords",
          "replyStyleCatalog",
          "customStyles",
          "replyTone",
          "replyMediaSuggestions",
          "autoRepost",
          "autoRepostTopics",
          "feedbackExtraContext",
        ]);
        if (!s) throw new Error("Hãy tải lại trang X.");
        const provider = s.provider || "gemini";
        if (provider === "api" && !/^sk-[A-Za-z0-9_-]{20,}$/.test(s.apiKey || ""))
          throw new Error("Mở side panel và nhập API key.");
        if (provider === "chatgpt" && !s.chatgptModel)
          throw new Error("Kết nối ChatGPT và chọn model.");
        const hasGeminiKey =
          !!String(s.geminiKey || "").trim() ||
          (Array.isArray(s.geminiKeys) &&
            s.geminiKeys.some((item) =>
              String(typeof item === "string" ? item : item?.key || "").trim(),
            ));
        if (provider === "gemini" && !hasGeminiKey)
          throw new Error("Nhập Gemini API key trong cài đặt.");
        if (provider === "deepseek" && !s.deepseekKey)
          throw new Error("Nhập DeepSeek API key trong cài đặt.");
        const model =
          provider === "chatgpt"
            ? s.chatgptModel
            : provider === "gemini"
              ? s.geminiModel || "gemini-3.5-flash-lite"
              : provider === "deepseek"
                ? s.deepseekModel || "deepseek-flash"
                : s.apiModel || "gpt-4.1-mini";
        const styleCatalog = [
          ...(Array.isArray(s.replyStyleCatalog) ? s.replyStyleCatalog : []),
          ...(Array.isArray(s.customStyles) ? s.customStyles : []),
        ];
        const selectedStyle = styleCatalog.find((item) => item?.id === s.styleId) || null;
        const selectedStylePrompt = selectedStyle?.prompt || s.stylePrompt || "";
        // Keep the numeric constraint alongside the prompt. A style can be
        // enriched by preferences/corpus hints later, so it is safer to pass
        // the user setting as structured data instead of re-parsing the prompt.
        const localWordRangeEnabled = wordRange.dataset.enabled === "true";
        if (!localWordRangeEnabled) {
          wordRangeMin.value = String(Math.min(100, Math.max(1, Number(s.styleMinWords) || 6)));
          wordRangeMax.value = String(
            Math.min(100, Math.max(Number(wordRangeMin.value), Number(s.styleMaxWords) || 10)),
          );
        }
        normalizeWordRange();
        const localWordRange = {
          min: Number(wordRangeMin.value),
          max: Number(wordRangeMax.value),
        };
        const requestPost = { ...post };
        // Otherwise the background must use the latest side-panel range.
        delete requestPost.styleWordRange;
        delete requestPost.style_word_range;
        const data = await request({
          provider,
          apiKey: s.apiKey,
          geminiKey: s.geminiKey,
          geminiKeys: s.geminiKeys,
          deepseekKey: s.deepseekKey,
          model,
          // Automatic mode must use the exact same provider path as a manual
          // click.  The loop owns navigation/waiting only; it must not opt the
          // request into the auto-only model/key fallback branch, which can
          // multiply requests and turn one transient 429/503 into a storm.
          autoFlow: false,
          force,
          post: {
            ...requestPost,
            draft_text: draftText,
            feedbackExtraContext: String(s.feedbackExtraContext || "").slice(0, 500),
            style:
              selectedStylePrompt +
              " " +
              (s.replyTone === "male"
                ? "The reply author is male. Use a natural masculine voice while preserving the post's original language; do not mention gender."
                : s.replyTone === "female"
                  ? "The reply author is female. Use a natural feminine voice while preserving the post's original language; do not mention gender."
                  : ""),
            ...(localWordRangeEnabled ? { styleWordRange: localWordRange } : {}),
            classifyTopic: !!s.autoRepost,
            autoRepostTopics: s.autoRepost
              ? normalizedRepostTopics(
                  Array.isArray(s.autoRepostTopics)
                    ? s.autoRepostTopics
                    : ["Ăn uống", "Đồ ăn", "Kinh tế", "Đời sống thường ngày", "Chào buổi sáng"],
                )
              : [],
            replyCount,
            fastMode: !!s.fastReplyMode,
            excludeReplies: force ? state.replyHistory : [],
            quickGreetingUsed: state.replyHistory.length > 0,
            replyMediaSuggestions: !!s.replyMediaSuggestions,
          },
        });
        if (
          !pending &&
          box.isConnected &&
          location.pathname.match(/\/status\/(\d+)/)?.[1] === box.dataset.postId
        ) {
          state.replies = data.result.replies;
          state.topic = String(data.result.topic || "")
            .replace(/\s+/gu, " ")
            .trim()
            .slice(0, 180);
          state.autoSkipTopics = Array.isArray(data.result.auto_skip_topics)
            ? data.result.auto_skip_topics.map((value) => String(value).trim()).filter(Boolean)
            : [];
          box.dataset.replyTopic = state.topic;
          box.dataset.autoSkipTopics = state.autoSkipTopics.join("\n");
          updateInteractionStatus();
          if (s.autoRepost && globalThis.__assistantAutoFlowRunning !== true)
            repostManualPostIfEligible(
              box.dataset.primaryPostId,
              state.topic,
              box.dataset.targetKind,
            );
          state.replyHistory = [
            ...new Set([
              ...state.replyHistory,
              ...(state.replies || []).map((x) => x.reply).filter(Boolean),
            ]),
          ].slice(-30);
          state.selected = null;
          state.elapsedMs = performance.now() - started;
          render(box);
        }
      } catch (err) {
        results.textContent = err.message;
        results.classList.add("xra-error");
      } finally {
        running = false;
        generate.disabled = sync.disabled = false;
        if (pending && box.isConnected) {
          pending = false;
          run(true);
        }
      }
    };
    document.addEventListener("assistant-style-changed", () => {
      if (box.isConnected && (running || state.replies.length)) run(true);
    });
    generate.onclick = () => run(false);
    sync.onclick = () => run(true);
    const mountBox = () => {
      rebindEditor(editor());
      const host = composerHost();
      if (!host?.parentElement) return false;
      if (box.parentElement === host.parentElement && box.previousElementSibling === host)
        return true;
      host.insertAdjacentElement("afterend", box);
      return true;
    };
    remountBox = mountBox;
    // X may replace the editor subtree after a reply. Keep the card attached
    // to the current editor host without touching X's native toolbar row.
    box.__assistantRefreshComposer = (nextEditor) => {
      rebindEditor(nextEditor || editor());
      return remountBox?.() || false;
    };
    const mounted = mountBox();
    if (!mounted) {
      const retryMount = (attempt = 0) => {
        if (!box.isConnected || !e.isConnected || mountBox() || attempt >= 20) return;
        setTimeout(() => retryMount(attempt + 1), 250);
      };
      retryMount();
      const mountObserver = new MutationObserver(() => {
        if (mountObserver._timer) return;
        mountObserver._timer = setTimeout(() => {
          mountObserver._timer = 0;
          if (!box.isConnected || !e.isConnected) {
            mountObserver.disconnect();
            return;
          }
          if (mountBox()) mountObserver.disconnect();
        }, 120);
      });
      mountObserver.observe(document.body, { childList: true, subtree: true });
      setTimeout(() => mountObserver.disconnect(), 5000);
    }
    render(box);
    applyAiIconMask(box);
    if (saved.autoLike) likePost();
    if (saved.autoSuggest && globalThis.__assistantAutoFlowRunning !== true && !state.generated)
      run(false);
    mounting = false;
  }
  document.addEventListener(
    "click",
    (event) => {
      if (!event.target.closest?.('[data-testid="tweetButtonInline"]') || state.selected === null)
        return;
      const used = state.selected;
      setTimeout(() => {
        state.replies.splice(used, 1);
        state.selected = null;
        const box = document.querySelector(".xra-box");
        if (box) render(box);
      }, 0);
    },
    true,
  );
  let mountTimer = 0,
    adHideTimer = 0,
    lastAdHidePath = location.pathname;
  const scheduleAdHiding = () => {
    const path = location.pathname,
      routeChanged = path !== lastAdHidePath;
    lastAdHidePath = path;
    // Ad hiding only needs to run on Home, and only when it is enabled. A
    // route change still gets one pass so removed Home ads can be restored.
    if (!routeChanged && (!hideAdsEnabled || !/^\/home(?:\/|$)/i.test(path))) return;
    if (adHideTimer) return;
    adHideTimer = setTimeout(
      () => {
        adHideTimer = 0;
        applyAdHiding();
      },
      routeChanged ? 0 : 750,
    );
  };
  const safeMount = () => {
    injectQuoteButtons();
    mountAssistantButton();
    applyAiIconMask();
    const launcher = document.querySelector(".xra-assistant-fab");
    if (launcher) {
      launcher.title = "Mở Assistant";
      launcher.setAttribute("aria-label", "Mở Assistant");
    }
    mount().catch((e) => {
      mounting = false;
      if (contextError(e)) {
        invalid = true;
        observer?.disconnect();
      } else console.error("Assistant:", discreet(e.message));
    });
  };
  // The automatic flow may open X's native reply editor after navigation.
  // Mount immediately when that flow signals the editor is ready instead of
  // waiting for another unrelated mutation batch.
  window.addEventListener("assistant-auto-flow-mount", safeMount);
  const scheduleMount = () => {
    // Coalesce X's frequent feed mutations instead of restarting a full-page
    // scan for every small DOM update. A fixed window also avoids starvation
    // while X is continuously streaming timeline changes.
    if (mountTimer) return;
    mountTimer = setTimeout(() => {
      mountTimer = 0;
      // Ads are injected lazily as the feed streams in. Re-run the ad pass
      // on every DOM batch instead of checking only during initial load or a
      // settings change.
      scheduleAdHiding();
      safeMount();
    }, 500);
  };
  const assistantOwnedMutation = (node) => {
    const element = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
    return !!element?.closest?.(
      ".xra-box,.xra-sticky-user,.xra-assistant-fab,.xra-quote-top-wrap,.xra-quote-floating",
    );
  };
  observer = new MutationObserver((records) => {
    const relevant = records.some((record) => {
      if (assistantOwnedMutation(record.target)) return false;
      const changed = [...record.addedNodes, ...record.removedNodes];
      return !changed.length || changed.some((node) => !assistantOwnedMutation(node));
    });
    if (relevant) {
      scheduleMount();
      scheduleAdHiding();
    }
  });
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
  safeGet(["hideAds"]).then((s) => {
    hideAdsEnabled = !!s?.hideAds;
    applyAdHiding();
  });
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "local" && Object.hasOwn(changes, "hideAds")) {
        hideAdsEnabled = !!changes.hideAds.newValue;
        applyAdHiding();
      }
      scheduleMount();
    });
  } catch {}
  safeMount();
  // Cho phép nút Phân tích chuyển thành nút dừng trong lúc chờ mô hình, không khoá nút.
  async function composeQuoteFromArticle(article, button) {
    if (button.dataset.assistantQuoteRunning === "1") {
      button.dataset.assistantQuoteCancel = "1";
      button.title = "Đang dừng phân tích…";
      button.setAttribute("aria-label", "Đang dừng phân tích…");
      return;
    }
    button.dataset.assistantQuoteRunning = "1";
    button.dataset.assistantQuoteCancel = "0";
    button.classList.add("xra-quote-loading");
    button.title = "Dừng phân tích";
    button.setAttribute("aria-label", "Dừng phân tích");
    const cancelled = () => button.dataset.assistantQuoteCancel === "1";
    try {
      safeMessage({ type: "openPanel" }).catch(() => {});
      const post = await readQuotePost(article);
      if (cancelled()) return;
      if (!post) throw new Error("Không đọc được bài viết để phân tích.");
      if (
        !(await safeSet({
          quoteAnalysisState: {
            status: "loading",
            postUrl: post.url,
            updatedAt: Date.now(),
            draft: "",
            quotePost: { ...post, mediaInline: [] },
          },
        })) ||
        cancelled()
      )
        return;
      const s = await safeGet([
        "provider",
        "apiKey",
        "apiModel",
        "geminiKey",
        "geminiKeys",
        "geminiModel",
        "deepseekKey",
        "deepseekModel",
        "fastReplyMode",
        "quoteExtraPrompt",
      ]);
      if (cancelled()) return;
      const provider = s.provider || "gemini",
        model =
          provider === "gemini"
            ? s.geminiModel || "gemini-3.5-flash-lite"
            : provider === "deepseek"
              ? s.deepseekModel || "deepseek-flash"
              : s.apiModel || "gpt-4.1-mini",
        extraInstruction = String(s.quoteExtraPrompt || "").trim();
      const request = safeMessage({
          type: "composeQuotePost",
          provider,
          model,
          apiKey: s.apiKey,
          geminiKey: s.geminiKey,
          geminiKeys: s.geminiKeys,
          deepseekKey: s.deepseekKey,
          extraInstruction,
          post: { ...post, fastMode: true },
        }),
        timeout = new Promise((_, reject) =>
          setTimeout(() => reject(new Error("Phân tích quá lâu, hãy bấm lại để thử lại.")), 30000),
        );
      const r = await Promise.race([request, timeout]);
      if (cancelled()) return;
      if (invalid || !r) return;
      if (!r?.ok) throw new Error(r?.error || "Không tạo được bài trích dẫn.");
      await safeSet({
        quoteAnalysisState: {
          status: "ready",
          postUrl: post.url,
          updatedAt: Date.now(),
          draft: r.data.draft,
          model: r.data.model,
          quotePost: { ...post, mediaInline: [] },
        },
      });
    } catch (error) {
      if (contextError(error) || cancelled()) return;
      await safeSet({
        quoteAnalysisState: {
          status: "error",
          updatedAt: Date.now(),
          error: discreet(error.message),
        },
      });
    } finally {
      const wasCancelled = cancelled();
      button.dataset.assistantQuoteRunning = "0";
      button.dataset.assistantQuoteCancel = "0";
      button.classList.remove("xra-quote-loading");
      button.disabled = false;
      button.title = "Viết bài trích dẫn phân tích góc nhìn";
      button.setAttribute("aria-label", "Viết bài trích dẫn phân tích góc nhìn");
      if (wasCancelled)
        await safeSet({
          quoteAnalysisState: {
            status: "error",
            updatedAt: Date.now(),
            error: "Đã dừng phân tích.",
          },
        });
    }
  }
})();

// Scope reply-editor detection to the active status article; never mount into X's global post composer.
globalThis.__assistantScopedEditorFix = true;
