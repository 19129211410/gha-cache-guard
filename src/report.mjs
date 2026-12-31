const UNIT_NAMES = ['B', 'KB', 'MB', 'GB', 'TB'];

export function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) {
    return '0 B';
  }
  const exponent = Math.min(
    UNIT_NAMES.length - 1,
    Math.floor(Math.log(value) / Math.log(1024))
  );
  const scaled = value / 1024 ** exponent;
  if (exponent === 0) {
    return `${Math.round(scaled)} B`;
  }
  const digits = scaled >= 100 ? 1 : 2;
  return `${scaled.toFixed(digits)} ${UNIT_NAMES[exponent]}`;
}

export function renderProgressBar(pct, options = {}) {
  const width = Math.max(5, Math.trunc(Number(options.width ?? 20)));
  const unicode = options.unicode === true;
  const numericPct = Number.isFinite(Number(pct)) ? Math.max(0, Number(pct)) : 0;
  const clamped = Math.min(100, numericPct);
  const filled = Math.round((clamped / 100) * width);
  const empty = Math.max(0, width - filled);

  if (unicode) {
    return `${'\u2588'.repeat(filled)}${'\u2591'.repeat(empty)} ${numericPct.toFixed(1)}%`;
  }
  return `[${'#'.repeat(filled)}${'-'.repeat(empty)}] ${numericPct.toFixed(1)}%`;
}

function padCell(text, width, align = 'left') {
  const str = String(text);
  if (str.length >= width) {
    return str;
  }
  const padding = ' '.repeat(width - str.length);
  return align === 'right' ? `${padding}${str}` : `${str}${padding}`;
}

function truncateText(text, maxLength) {
  const str = String(text);
  if (str.length <= maxLength) {
    return str;
  }
  return `${str.slice(0, Math.max(1, maxLength - 3))}...`;
}

function renderAsciiTable(headers, rows, alignments = []) {
  const widths = headers.map((header, idx) => {
    let maxWidth = String(header).length;
    for (const row of rows) {
      const cellLen = String(row[idx] ?? '').length;
      if (cellLen > maxWidth) {
        maxWidth = cellLen;
      }
    }
    return maxWidth;
  });

  const headerLine = headers
    .map((h, i) => padCell(h, widths[i], alignments[i]))
    .join('  ');
  const separatorLine = widths.map((w) => '-'.repeat(w)).join('  ');
  const bodyLines = rows.map((row) =>
    row.map((cell, i) => padCell(cell, widths[i], alignments[i])).join('  ')
  );

  return [headerLine, separatorLine, ...bodyLines].join('\n');
}

function escapeMdCell(value) {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/`/g, "'")
    .replace(/[\r\n]+/g, ' ');
}

function escapeMdText(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/[\r\n]+/g, ' ');
}

function riskBadgeMarkdown(riskLevel) {
  switch (riskLevel) {
    case 'CRITICAL':
      return '`CRITICAL` (imminent LRU eviction)';
    case 'HIGH':
      return '`HIGH` (eviction pressure)';
    case 'MEDIUM':
      return '`MEDIUM` (watch growth)';
    default:
      return '`LOW` (healthy)';
  }
}

export function formatTextReport(
  analysis,
  prunePlan = null,
  pruneResult = null,
  options = {}
) {
  const topPrefixesLimit = Math.max(1, Number(options.topPrefixes ?? 10));
  const maxCandidates = Math.max(1, Number(options.maxCandidates ?? 10));
  const { summary, prefixGroups, refBreakdown, config, recommendations } = analysis;

  const lines = [];
  const targetLabel = analysis.repo ? ` (${analysis.repo})` : '';
  lines.push(`gha-cache-guard v0.1.0${targetLabel}`);
  lines.push('='.repeat(lines[0].length));
  lines.push(`Quota Usage : ${formatBytes(summary.totalBytes)} / ${summary.quotaGb.toFixed(2)} GB  ${renderProgressBar(summary.quotaPct, { width: 22, unicode: false })}`);
  lines.push(`LRU Risk    : ${summary.riskLevel}`);
  lines.push(`Active Cache: ${summary.activeCacheCount} total (${summary.listedCacheCount} analyzed)`);
  lines.push(
    `Zombies     : ${summary.zombieCount} total (${formatBytes(summary.zombieBytes)}) | ` +
      `${summary.reclaimableZombieCount} safe reclaimable (${formatBytes(summary.reclaimableBytes)}) | ` +
      `${summary.protectedZombieCount} protected`
  );
  lines.push(`Explosions  : ${summary.explosionCount} normalized prefix(es) flagged`);
  lines.push(`Protected   : ${config.protectRefs.join(', ')}`);
  lines.push('');

  lines.push('Top Cache Key Prefixes');
  if (prefixGroups.length === 0) {
    lines.push('  (no active caches found)');
  } else {
    const prefixRows = prefixGroups.slice(0, topPrefixesLimit).map((group) => [
      truncateText(group.prefix, 42),
      String(group.count),
      formatBytes(group.totalBytes),
      `${group.sharePct.toFixed(1)}%`,
      String(group.zombieCount),
      group.isExplosion ? 'EXPLOSION' : 'ok',
    ]);
    lines.push(
      renderAsciiTable(
        ['Prefix', 'Count', 'Size', 'Share', 'Zombies', 'Status'],
        prefixRows,
        ['left', 'right', 'right', 'right', 'right', 'left']
      )
    );
  }
  lines.push('');

  lines.push('Usage by Ref Class');
  const refOrder = ['default/protected', 'pull_request', 'other_branch'];
  const refRows = refOrder.map((refClass) => {
    const stats = refBreakdown[refClass];
    return [
      refClass,
      String(stats.count),
      formatBytes(stats.totalBytes),
      `${stats.sharePct.toFixed(1)}%`,
      String(stats.zombieCount),
      formatBytes(stats.zombieBytes),
    ];
  });
  lines.push(
    renderAsciiTable(
      ['Ref Class', 'Count', 'Size', 'Share', 'Zombies', 'Zombie Size'],
      refRows,
      ['left', 'right', 'right', 'right', 'right', 'right']
    )
  );

  if (prunePlan) {
    lines.push('');
    const modeLabel =
      pruneResult && pruneResult.dryRun === false ? 'LIVE PRUNE' : 'DRY-RUN PRUNE PLAN';
    lines.push(`Safe Prune (${modeLabel})`);
    lines.push(
      `  Eligible unprotected zombies : ${prunePlan.totalEligibleCount} (${formatBytes(prunePlan.totalEligibleBytes)})`
    );
    lines.push(
      `  Selected candidates          : ${prunePlan.candidateCount} (${formatBytes(prunePlan.reclaimableBytes)})`
    );
    lines.push(
      `  Protected zombies spared     : ${prunePlan.skippedProtectedCount} (${formatBytes(prunePlan.skippedProtectedBytes)})`
    );
    if (prunePlan.skippedByLimitCount > 0) {
      lines.push(`  Deferred by --max-delete     : ${prunePlan.skippedByLimitCount}`);
    }

    if (pruneResult && pruneResult.dryRun === false) {
      lines.push(
        `  Deleted                      : ${pruneResult.deletedCount} (${formatBytes(pruneResult.reclaimedBytes)} reclaimed)`
      );
      if (pruneResult.failedCount > 0) {
        lines.push(`  Failed deletes               : ${pruneResult.failedCount}`);
      }
    } else if (prunePlan.candidateCount > 0) {
      lines.push('  Status                       : Dry-run only (pass --prune to delete candidates)');
    }

    if (prunePlan.candidates.length > 0) {
      const candidateRows = prunePlan.candidates.slice(0, maxCandidates).map((entry) => [
        String(entry.id),
        truncateText(entry.ref || '<none>', 26),
        truncateText(entry.key, 34),
        formatBytes(entry.sizeInBytes),
        `${entry.ageHours.toFixed(1)}h`,
      ]);
      lines.push('');
      lines.push(
        renderAsciiTable(
          ['ID', 'Ref', 'Key', 'Size', 'Age'],
          candidateRows,
          ['right', 'left', 'left', 'right', 'right']
        )
      );
      if (prunePlan.candidates.length > maxCandidates) {
        lines.push(
          `  ... and ${prunePlan.candidates.length - maxCandidates} more candidate(s)`
        );
      }
    }
  }

  if (recommendations.length > 0) {
    lines.push('');
    lines.push('Recommendations');
    for (const rec of recommendations) {
      lines.push(`  - ${rec}`);
    }
  }

  return `${lines.join('\n')}\n`;
}

export function formatJsonReport(analysis, prunePlan = null, pruneResult = null) {
  const payload = {
    version: '0.1.0',
    repo: analysis.repo,
    generatedAt: analysis.generatedAt,
    config: analysis.config,
    summary: analysis.summary,
    prefixGroups: analysis.prefixGroups,
    explosions: analysis.explosions,
    refBreakdown: analysis.refBreakdown,
    zombies: {
      totalCount: analysis.summary.zombieCount,
      totalBytes: analysis.summary.zombieBytes,
      protectedCount: analysis.summary.protectedZombieCount,
      protectedBytes: analysis.summary.protectedZombieBytes,
      reclaimableCount: analysis.summary.reclaimableZombieCount,
      reclaimableBytes: analysis.summary.reclaimableBytes,
      entries: analysis.zombies,
    },
    prune: prunePlan
      ? {
          plan: prunePlan,
          result: pruneResult ?? null,
        }
      : null,
    recommendations: analysis.recommendations,
  };

  return `${JSON.stringify(payload, null, 2)}\n`;
}

export function formatMarkdownReport(
  analysis,
  prunePlan = null,
  pruneResult = null,
  options = {}
) {
  const topPrefixesLimit = Math.max(1, Number(options.topPrefixes ?? 10));
  const maxCandidates = Math.max(1, Number(options.maxCandidates ?? 15));
  const { summary, prefixGroups, refBreakdown, config, recommendations } = analysis;

  const lines = [];
  const headingSuffix = analysis.repo ? ` — \`${escapeMdCell(analysis.repo)}\`` : '';
  lines.push(`## gha-cache-guard Audit${headingSuffix}`);
  lines.push('');
  lines.push(
    `**Quota:** \`${renderProgressBar(summary.quotaPct, { width: 20, unicode: true })}\` ` +
      `(${formatBytes(summary.totalBytes)} / ${summary.quotaGb.toFixed(2)} GB) · ` +
      `**LRU Risk:** ${riskBadgeMarkdown(summary.riskLevel)}`
  );
  lines.push('');
  lines.push('| Metric | Value |');
  lines.push('| --- | ---: |');
  lines.push(`| Active Caches | ${summary.activeCacheCount} (${summary.listedCacheCount} analyzed) |`);
  lines.push(`| Quota Utilization | ${summary.quotaPct.toFixed(1)}% |`);
  lines.push(`| Key Explosions Flagged | ${summary.explosionCount} |`);
  lines.push(`| Zombie Caches (>= ${config.zombieHours}h, never reused) | ${summary.zombieCount} (${formatBytes(summary.zombieBytes)}) |`);
  lines.push(`| Safe Reclaimable (non-protected) | ${summary.reclaimableZombieCount} (${formatBytes(summary.reclaimableBytes)}) |`);
  lines.push(`| Protected Zombies Spared | ${summary.protectedZombieCount} (${formatBytes(summary.protectedZombieBytes)}) |`);
  lines.push('');

  lines.push('### Top Cache Key Prefixes');
  lines.push('');
  if (prefixGroups.length === 0) {
    lines.push('_No active caches found._');
  } else {
    lines.push('| Normalized Prefix | Count | Unique Keys | Size | Share | Zombies | Status |');
    lines.push('| --- | ---: | ---: | ---: | ---: | ---: | --- |');
    for (const group of prefixGroups.slice(0, topPrefixesLimit)) {
      const status = group.isExplosion ? '**EXPLOSION**' : 'ok';
      lines.push(
        `| \`${escapeMdCell(group.prefix)}\` | ${group.count} | ${group.uniqueKeyCount} | ` +
          `${formatBytes(group.totalBytes)} | ${group.sharePct.toFixed(1)}% | ${group.zombieCount} | ${status} |`
      );
    }
  }
  lines.push('');

  lines.push('### Usage by Ref Class');
  lines.push('');
  lines.push('| Ref Class | Caches | Size | Share | Zombies | Zombie Size |');
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: |');
  for (const refClass of ['default/protected', 'pull_request', 'other_branch']) {
    const stats = refBreakdown[refClass];
    lines.push(
      `| \`${refClass}\` | ${stats.count} | ${formatBytes(stats.totalBytes)} | ` +
        `${stats.sharePct.toFixed(1)}% | ${stats.zombieCount} | ${formatBytes(stats.zombieBytes)} |`
    );
  }
  lines.push('');

  if (prunePlan) {
    const isLive = Boolean(pruneResult && pruneResult.dryRun === false);
    lines.push(`### Safe Prune Summary (${isLive ? 'Live' : 'Dry-Run'})`);
    lines.push('');
    lines.push(
      `- **Protected refs (hard-guarded):** ${prunePlan.protectRefs.map((r) => `\`${escapeMdCell(r)}\``).join(', ')}`
    );
    lines.push(
      `- **Protected zombies spared:** ${prunePlan.skippedProtectedCount} (${formatBytes(prunePlan.skippedProtectedBytes)})`
    );
    lines.push(
      `- **Eligible unprotected zombies:** ${prunePlan.totalEligibleCount} (${formatBytes(prunePlan.totalEligibleBytes)})`
    );
    if (isLive) {
      lines.push(
        `- **Deleted:** ${pruneResult.deletedCount} / ${pruneResult.plannedCount} (${formatBytes(pruneResult.reclaimedBytes)} reclaimed)`
      );
      if (pruneResult.failedCount > 0) {
        lines.push(`- **Failed deletes:** ${pruneResult.failedCount}`);
      }
    } else {
      lines.push(
        `- **Dry-run candidates:** ${prunePlan.candidateCount} (${formatBytes(prunePlan.reclaimableBytes)} reclaimable; no caches were deleted)`
      );
    }

    if (prunePlan.candidates.length > 0) {
      lines.push('');
      lines.push('| Cache ID | Ref | Key | Size | Age |');
      lines.push('| ---: | --- | --- | ---: | ---: |');
      for (const entry of prunePlan.candidates.slice(0, maxCandidates)) {
        lines.push(
          `| ${entry.id} | \`${escapeMdCell(entry.ref || '<none>')}\` | \`${escapeMdCell(entry.key)}\` | ` +
            `${formatBytes(entry.sizeInBytes)} | ${entry.ageHours.toFixed(1)}h |`
        );
      }
      if (prunePlan.candidates.length > maxCandidates) {
        lines.push('');
        lines.push(
          `_... and ${prunePlan.candidates.length - maxCandidates} additional candidate(s)._`
        );
      }
    }
    lines.push('');
  }

  if (recommendations.length > 0) {
    lines.push('### Recommendations');
    lines.push('');
    for (const rec of recommendations) {
      lines.push(`- ${escapeMdText(rec)}`);
    }
    lines.push('');
  }

  return `${lines.join('\n')}`;
}
