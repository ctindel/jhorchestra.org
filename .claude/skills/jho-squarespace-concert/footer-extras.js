// Verbatim copy of the EXTRAS block in the Squarespace footer script (Code Injection).
// Kept here so footer-extras.test.mjs can run it. If you change one, change both.
  /* =========================================================
     EXTRAS (data-driven; no footer edit per event)
     jho-data "links": [{label, url}] and "programNotes":
     text, or {label, url}. Only http(s) URLs are rendered.
     ========================================================= */

  function safeLinkURL(value) {
    if (typeof value !== "string") {
      return "";
    }

    const url = cleanURL(value);

    return /^https?:\/\/[^\s]+$/i.test(url)
      ? url
      : "";
  }

  function getExtras(event) {
    const data =
      (event && event.data) || {};

    const links = [];
    let notes = "";

    const pn = data.programNotes;

    if (typeof pn === "string") {
      notes = cleanText(pn).slice(0, 600);
    } else if (
      pn &&
      typeof pn === "object"
    ) {
      const url = safeLinkURL(pn.url);

      if (url) {
        links.push({
          label:
            (typeof pn.label === "string" &&
              cleanText(pn.label).slice(0, 60)) ||
            "Program Notes",
          url
        });
      }
    }

    if (Array.isArray(data.links)) {
      data.links.forEach(item => {
        if (
          !item ||
          typeof item !== "object" ||
          typeof item.label !== "string"
        ) {
          return;
        }

        const label =
          cleanText(item.label).slice(0, 60);

        const url =
          safeLinkURL(item.url);

        if (label && url) {
          links.push({ label, url });
        }
      });
    }

    return { links, notes };
  }

  function renderExtraLinks(event, className) {
    return getExtras(event)
      .links
      .map(
        link =>
          '<a' +
          (className
            ? ' class="' + className + '"'
            : "") +
          ' href="' + escapeHTML(link.url) + '"' +
          ' target="_blank"' +
          ' rel="noopener noreferrer">' +
          escapeHTML(link.label) +
          "</a>"
      )
      .join("");
  }

  function renderExtraNotes(event) {
    const notes =
      getExtras(event).notes;

    return notes
      ? '<div class="jho-extra-notes">' +
        escapeHTML(notes) +
        "</div>"
      : "";
  }

