import React from 'react';
import { ImageFilter } from '@/hooks/useImageFilters';
import { FILTER_DEFINITIONS, getFilterDefinition, type FilterDefinition } from '@/hooks/filterDefinitions';
import { ANY_NUMBER, ODD_KERNEL_SIZE, WHOLE_NUMBER, type NumberFieldRule } from '@/lib/numberField';
import { NumberField } from '@/components/shared/NumberField';

type FilterParameter = FilterDefinition['parameters'][number];
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Card } from '@/components/ui/card';
import { ChevronUp, ChevronDown, X } from 'lucide-react';

interface FilterEditorProps {
  filter: ImageFilter;
  index: number;
  onUpdate: (index: number, updates: Partial<ImageFilter>) => boolean;
  onRemove: (index: number) => void;
  onMoveUp: (index: number) => void;
  onMoveDown: (index: number) => void;
  isFirst: boolean;
  isLast: boolean;
}

/** A number parameter of a filter. Text that does not read as a number shows its error and changes nothing. */
function FilterNumberInput({ param, value, index, onUpdate }: {
  param: FilterParameter;
  value: number;
  index: number;
  onUpdate: (index: number, updates: Partial<ImageFilter>) => boolean;
}) {
  return (
    <div className="space-y-1">
      <Label className="text-xs">{param.name}</Label>
      <NumberField
        className="h-8 text-xs"
        value={value}
        rule={ANY_NUMBER}
        onCommit={(v) => onUpdate(index, { [param.key]: v })}
      />
      <p className="text-xs text-muted-foreground">{param.description}</p>
    </div>
  );
}

/** A (height, width) pair of a filter, each read with `rule`: a kernel size (odd) or the CLAHE tile grid (whole). */
function FilterTupleInput({ param, value, rule, index, onUpdate }: {
  param: FilterParameter;
  value: [number, number];
  rule: NumberFieldRule;
  index: number;
  onUpdate: (index: number, updates: Partial<ImageFilter>) => boolean;
}) {
  return (
    <div className="space-y-1">
      <Label className="text-xs">{param.name}</Label>
      <div className="flex gap-2">
        <div className="flex-1">
          <NumberField
            className="h-8 text-xs"
            placeholder="H"
            value={value[0]}
            rule={rule}
            onCommit={(v) => onUpdate(index, { [param.key]: [v, value[1]] })}
          />
        </div>
        <div className="flex-1">
          <NumberField
            className="h-8 text-xs"
            placeholder="W"
            value={value[1]}
            rule={rule}
            onCommit={(v) => onUpdate(index, { [param.key]: [value[0], v] })}
          />
        </div>
      </div>
      <p className="text-xs text-muted-foreground">{param.description}</p>
    </div>
  );
}

export function FilterEditor({
  filter,
  index,
  onUpdate,
  onRemove,
  onMoveUp,
  onMoveDown,
  isFirst,
  isLast
}: FilterEditorProps) {
  const definition = getFilterDefinition(filter.type);

  if (!definition) return null;

  const renderParameter = (param: typeof definition.parameters[0]) => {
    const value = filter[param.key];

    switch (param.type) {
      case 'number':
        return (
          <FilterNumberInput
            key={param.key as string}
            param={param}
            value={value as number}
            index={index}
            onUpdate={onUpdate}
          />
        );

      case 'tuple':
      case 'kernel':
        return (
          <FilterTupleInput
            key={param.key as string}
            param={param}
            value={value as [number, number]}
            rule={param.type === 'kernel' ? ODD_KERNEL_SIZE : WHOLE_NUMBER}
            index={index}
            onUpdate={onUpdate}
          />
        );

      case 'text':
        return (
          <div key={param.key as string} className="space-y-1">
            <Label className="text-xs">{param.name}</Label>
            <Input
              type="text"
              value={String(value ?? '')}
              onChange={(e) => onUpdate(index, { [param.key]: e.target.value || null })}
              className="h-8 text-xs"
              placeholder={param.description}
            />
            <p className="text-xs text-muted-foreground">{param.description}</p>
          </div>
        );

      default:
        return null;
    }
  };

  return (
    <Card className="p-3 space-y-2">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold">{index + 1}. {definition.name}</span>
          <span className="text-xs px-2 py-0.5 rounded bg-muted">
            {definition.category}
          </span>
        </div>
        <div className="flex gap-1">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => onMoveUp(index)}
            disabled={isFirst}
            className="h-7 w-7 p-0"
          >
            <ChevronUp className="h-4 w-4" />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => onMoveDown(index)}
            disabled={isLast}
            className="h-7 w-7 p-0"
          >
            <ChevronDown className="h-4 w-4" />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => onRemove(index)}
            className="h-7 w-7 p-0 text-destructive hover:text-destructive"
          >
            <X className="h-4 w-4" />
          </Button>
        </div>
      </div>
      
      <p className="text-xs text-muted-foreground">{definition.description}</p>
      
      {definition.parameters.length > 0 && (
        <div className="space-y-2 pt-2 border-t">
          {definition.parameters.map(renderParameter)}
        </div>
      )}
    </Card>
  );
}

interface FilterSelectorProps {
  onAddFilter: (type: ImageFilter['type']) => void;
}

export function FilterSelector({ onAddFilter }: FilterSelectorProps) {
  const [selectedType, setSelectedType] = React.useState<ImageFilter['type']>('gaussian');
  
  const handleAdd = () => {
    onAddFilter(selectedType);
  };
  
  return (
    <div className="flex gap-2">
      <Select value={selectedType} onValueChange={(v) => setSelectedType(v as ImageFilter['type'])}>
        <SelectTrigger className="w-64">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <div className="px-2 py-1 text-xs font-semibold text-muted-foreground">Batch Filters</div>
          {FILTER_DEFINITIONS.filter(f => f.category === 'batch').map(def => (
            <SelectItem key={def.type} value={def.type}>
              {def.name}
            </SelectItem>
          ))}
          <div className="px-2 py-1 text-xs font-semibold text-muted-foreground border-t mt-1">Spatial Filters</div>
          {FILTER_DEFINITIONS.filter(f => f.category === 'spatial').map(def => (
            <SelectItem key={def.type} value={def.type}>
              {def.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Button onClick={handleAdd} size="sm">
        Add Filter
      </Button>
    </div>
  );
}
