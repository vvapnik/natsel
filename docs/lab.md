---
title: Lab — natsel on this site
description: Live results of natsel running on this very site. Which alleles win, how traffic is shared between species, and which species you are seeing.
hide: [toc]
---

# Lab

This site runs natsel on itself. Its headline, lead and buttons are genes, and every visitor sees one
species: one allele of each gene. Below is what the traffic says so far.

<div id="natsel-lab" class="ns-lab">
<p class="ns-lab-muted">Loading the live numbers…</p>
<noscript><p>The live numbers need JavaScript.</p></noscript>
</div>

## How to read it

- **Conversion** is clicks on the goal link per page view of a species, not per visitor. An allele's numbers are
  the sum over the species that carry it.
- The **interval** is the 95% Wilson interval. While intervals overlap, the traffic has not decided yet.
- **Lift** compares an allele with the default allele (0) of the same gene.
- Numbers are hourly aggregates of the last 30 days, refreshed every few minutes. natsel stores no IP address,
  no browser string and no visitor id, and sets no cookie by default: you stay in one species for a day.
