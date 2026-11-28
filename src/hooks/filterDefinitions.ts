import type { FilterType, ImageFilter } from './useImageFilters';

export interface FilterDefinition {
  type: FilterType;
  name: string;
  description: string;
  category: 'batch' | 'spatial';
  parameters: {
    name: string;
    key: keyof ImageFilter;
    /** `kernel`: an odd [height, width] kernel size. `tuple`: any whole-number pair (the CLAHE tile grid). */
    type: 'number' | 'tuple' | 'kernel' | 'text' | 'select';
    min?: number;
    max?: number;
    step?: number;
    options?: { value: any; label: string }[];
    description: string;
  }[];
}

export const FILTER_DEFINITIONS: FilterDefinition[] = [
  // Batch Filters
  {
    type: 'time',
    name: 'Time Filter',
    description: 'Subtract local minimum across time for each pixel. Uses global batch size (set in Performance settings).',
    category: 'batch',
    parameters: []
  },
  {
    type: 'pod',
    name: 'POD Filter',
    description: 'Proper Orthogonal Decomposition - removes coherent structures. Uses global batch size (set in Performance settings).',
    category: 'batch',
    parameters: [
      {
        name: 'Eigenvector Mean Threshold',
        key: 'eps_auto_psi',
        type: 'number',
        min: 0.001,
        max: 1.0,
        step: 0.001,
        description: 'Noise modes start at the first mode whose eigenvector mean is below this (and whose eigenvalue difference passes too)'
      },
      {
        name: 'Eigenvalue Difference Threshold',
        key: 'eps_auto_sigma',
        type: 'number',
        min: 0.001,
        max: 1.0,
        step: 0.001,
        description: 'Noise modes start at the first mode whose eigenvalue difference is below this times the largest eigenvalue (and whose eigenvector mean passes too)'
      }
    ]
  },

  // Spatial Filters
  {
    type: 'invert',
    name: 'Invert',
    description: 'Invert image intensity (max - pixel). For shadowgraph PIV where particles are dark on a bright background.',
    category: 'spatial',
    parameters: []
  },
  {
    type: 'clahe',
    name: 'CLAHE',
    description: 'Contrast Limited Adaptive Histogram Equalization. Enhances local contrast, useful for uneven illumination or low-contrast regions.',
    category: 'spatial',
    parameters: [
      {
        name: 'Clip Limit',
        key: 'clip_limit',
        type: 'number',
        min: 0.1,
        max: 40.0,
        step: 0.1,
        description: 'Contrast limit threshold'
      },
      {
        name: 'Tile Grid Size',
        key: 'tile_grid_size',
        type: 'tuple',
        min: 2,
        max: 64,
        step: 1,
        description: 'Tiles down (H) and across (W), each equalised on its own histogram'
      }
    ]
  },
  {
    type: 'gaussian',
    name: 'Gaussian Blur',
    description: 'Gaussian low-pass smoothing. Reduces high-frequency noise while preserving large-scale intensity.',
    category: 'spatial',
    parameters: [
      {
        name: 'Kernel Size',
        key: 'size',
        type: 'kernel',
        description: 'Kernel size [height, width] in pixels, each odd (arrow keys step by 2)'
      },
      {
        name: 'Sigma',
        key: 'sigma',
        type: 'number',
        min: 0.1,
        max: 10.0,
        step: 0.1,
        description: 'Standard deviation of the Gaussian (pixels)'
      }
    ]
  },
  {
    type: 'median',
    name: 'Median',
    description: 'Replaces each pixel with the median of its neighbourhood. Removes salt-and-pepper noise and hot pixels without blurring edges.',
    category: 'spatial',
    parameters: [
      {
        name: 'Kernel Size',
        key: 'size',
        type: 'kernel',
        description: 'Kernel size [height, width] in pixels, each odd (arrow keys step by 2)'
      }
    ]
  },
  {
    type: 'lmax',
    name: 'Local Maximum',
    description: 'Replaces each pixel with the maximum in its neighbourhood (morphological dilation). Expands bright features — useful for detecting particle locations.',
    category: 'spatial',
    parameters: [
      {
        name: 'Kernel Size',
        key: 'size',
        type: 'kernel',
        description: 'Kernel size [height, width] in pixels, each odd (arrow keys step by 2)'
      }
    ]
  },
  {
    type: 'maxnorm',
    name: 'Background Normalize',
    description: 'Divides by the smoothed local background (sliding minimum). Equalizes illumination gradients across the image while preserving particle contrast. Max gain limits amplification in dark regions.',
    category: 'spatial',
    parameters: [
      {
        name: 'Kernel Size',
        key: 'size',
        type: 'kernel',
        description: 'Kernel size [height, width] in pixels, each odd (arrow keys step by 2)'
      },
      {
        name: 'Max Gain',
        key: 'max_gain',
        type: 'number',
        min: 0.1,
        max: 10.0,
        step: 0.1,
        description: 'Maximum amplification allowed (caps gain in dark regions)'
      }
    ]
  },
  {
    type: 'norm',
    name: 'Range Normalize',
    description: 'Subtracts the local minimum then divides by the local range (max − min). Maps each pixel to [0, 1] relative to its neighbourhood. Good general-purpose contrast equalization.',
    category: 'spatial',
    parameters: [
      {
        name: 'Kernel Size',
        key: 'size',
        type: 'kernel',
        description: 'Kernel size [height, width] in pixels, each odd (arrow keys step by 2)'
      },
      {
        name: 'Max Gain',
        key: 'max_gain',
        type: 'number',
        min: 0.1,
        max: 10.0,
        step: 0.1,
        description: 'Maximum amplification allowed (caps gain in low-contrast regions)'
      }
    ]
  },
  {
    type: 'norm2',
    name: 'Smoothed Range Normalize',
    description: 'Like Range Normalize, but smooths the min and max envelopes before normalizing. More robust to single-pixel noise spikes. Use when standard Range Normalize produces noisy results.',
    category: 'spatial',
    parameters: [
      {
        name: 'Kernel Size',
        key: 'size',
        type: 'kernel',
        description: 'Kernel size [height, width] in pixels, each odd (arrow keys step by 2)'
      },
      {
        name: 'Max Gain',
        key: 'max_gain',
        type: 'number',
        min: 0.1,
        max: 10.0,
        step: 0.1,
        description: 'Maximum amplification allowed'
      }
    ]
  },
  {
    type: 'meannorm',
    name: 'Mean Normalize',
    description: 'Divides every frame by its own mean intensity. Equalizes pair-to-pair brightness (laser energy drift) so bright pairs do not dominate ensemble correlation sums. Global gain only — use Range/Background Normalize for within-frame illumination gradients.',
    category: 'spatial',
    parameters: []
  },
  {
    type: 'ssmin',
    name: 'SSMin',
    description: 'Sliding minimum background subtraction. Median-smooths, extracts the local minimum (background envelope), box-smooths it, and subtracts. Removes slowly-varying background (laser sheet profile, reflections). Output clipped to ≥ 0.',
    category: 'spatial',
    parameters: [
      {
        name: 'Kernel Size',
        key: 'size',
        type: 'kernel',
        description: 'Kernel size [height, width] in pixels, each odd (arrow keys step by 2)'
      }
    ]
  },
];

export function getFilterDefinition(type: FilterType): FilterDefinition | undefined {
  return FILTER_DEFINITIONS.find(f => f.type === type);
}

function requireDefinition(type: unknown): FilterDefinition {
  const definition = FILTER_DEFINITIONS.find(f => f.type === type);
  if (!definition) throw new Error(`"${String(type)}" is not a filter this GUI knows`);
  return definition;
}

/**
 * A filter as `filters` in config.yaml holds it: its type and the parameters its
 * definition lists, each only when the filter has it. The config load and the save
 * share this list, so every parameter of a filter reaches the file and no key the
 * filter does not take does (the config schema refuses both a missing parameter and
 * an unknown key).
 */
export function filterEntry(filter: { type: unknown; [key: string]: unknown }): ImageFilter {
  const definition = requireDefinition(filter.type);
  const entry: ImageFilter = { type: definition.type };
  for (const param of definition.parameters) {
    if (filter[param.key as string] !== undefined) entry[param.key] = filter[param.key as string];
  }
  return entry;
}

export function getBatchFilters(): FilterDefinition[] {
  return FILTER_DEFINITIONS.filter(f => f.category === 'batch');
}

export function getSpatialFilters(): FilterDefinition[] {
  return FILTER_DEFINITIONS.filter(f => f.category === 'spatial');
}
