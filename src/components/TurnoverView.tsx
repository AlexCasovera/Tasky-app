// src/components/TurnoverView.tsx
// @ts-nocheck
import React, { useState, useEffect, useMemo } from 'react';
import { supabase } from '../supabaseClient';
import { daysOfWeek, getCompanyBadgeStyle, shouldPulseNewTask } from '../utils';

const getDisplayDate = (task) => {
  if (task?.status === 'completed' && Array.isArray(task.completedDates) && task.completedDates.length > 0) {
    const sorted = [...task.completedDates].filter(Boolean).sort();
    if (sorted.length > 0) return sorted[sorted.length - 1];
  }
  return task?.date || '';
};

export default function TurnoverView({
  activeTasks,
  userRole,
  currentUserName,
  handleOpenModal,
  renderPriorityPill,
  getMemberConfig,
  isTaskPastDue,
  formatDateKey,
  currentDate,
  hidePropertyTasksOnBoard,
  setHidePropertyTasksOnBoard
}) {
  const [properties, setProperties] = useState([]);
  const [propertyUnits, setPropertyUnits] = useState([]);
  const [isLoading, setIsLoading] = useState(true);

  const [selectedPropertyName, setSelectedPropertyName] = useState(null);
  const [selectedUnitFilter, setSelectedUnitFilter] = useState('ALL'); // 'ALL' | 'WHOLE' | unit_name
  const [hiddenProperties, setHiddenProperties] = useState([]);
  const [showCompleted, setShowCompleted] = useState(false);

  // List vs. Month view inside a property
  const [viewMode, setViewMode] = useState('list'); // 'list' | 'month'
  const [calendarDate, setCalendarDate] = useState(() => new Date(currentDate || Date.now()));

  useEffect(() => {
    async function fetchStructure() {
      setIsLoading(true);
      try {
        const [{ data: propsData }, { data: unitsData }] = await Promise.all([
          supabase.from('properties').select('*').eq('active', true).order('name'),
          supabase.from('property_units').select('*').eq('active', true).order('unit_name')
        ]);
        if (propsData) setProperties(propsData);
        if (unitsData) setPropertyUnits(unitsData);
      } finally {
        setIsLoading(false);
      }
    }
    fetchStructure();
  }, []);

 const isAdmin = String(userRole || '').toLowerCase().trim() === 'admin';

  const propertyTasks = useMemo(() => {
    return (activeTasks || []).filter(t => {
      if (!t.propertyName || !String(t.propertyName).trim()) return false;
      if (!showCompleted && t.status === 'completed') return false;

      // Employees only see property tasks assigned to them
      if (!isAdmin) {
        const assignees = Array.isArray(t.assignees) ? t.assignees : [];
        if (!assignees.includes(currentUserName)) return false;
      }

      return true;
    });
  }, [activeTasks, showCompleted, isAdmin, currentUserName]);

  const visibleProperties = properties.filter(p => !hiddenProperties.includes(p.name));

  const getPropertyStats = (propName) => {
    const tasksForProp = propertyTasks.filter(t => t.propertyName === propName);
    const wholePropCount = tasksForProp.filter(t => !t.unitName || !String(t.unitName).trim()).length;
    const unitCount = tasksForProp.length - wholePropCount;
    const overdueCount = tasksForProp.filter(t => isTaskPastDue(t)).length;
    return { total: tasksForProp.length, wholePropCount, unitCount, overdueCount, tasks: tasksForProp };
  };

  const selectedPropUnits = selectedPropertyName
    ? propertyUnits.filter(u => u.property_name === selectedPropertyName)
    : [];

  const filteredDetailTasks = useMemo(() => {
    if (!selectedPropertyName) return [];
    const base = propertyTasks.filter(t => t.propertyName === selectedPropertyName);
    if (selectedUnitFilter === 'ALL') return base;
    if (selectedUnitFilter === 'WHOLE') {
      return base.filter(t => !t.unitName || !String(t.unitName).trim());
    }
    return base.filter(t => t.unitName === selectedUnitFilter);
  }, [propertyTasks, selectedPropertyName, selectedUnitFilter]);

  const sortedDetailTasks = useMemo(() => {
    return [...filteredDetailTasks].sort((a, b) => {
      const aPast = isTaskPastDue(a);
      const bPast = isTaskPastDue(b);
      if (aPast !== bPast) return aPast ? -1 : 1;
      return (getDisplayDate(a) || '9999-12-31').localeCompare(getDisplayDate(b) || '9999-12-31');
    });
  }, [filteredDetailTasks]);

  const handlePrevMonth = () => {
    const next = new Date(calendarDate);
    next.setMonth(next.getMonth() - 1);
    setCalendarDate(next);
  };

  const handleNextMonth = () => {
    const next = new Date(calendarDate);
    next.setMonth(next.getMonth() + 1);
    setCalendarDate(next);
  };

  const handleTodayMonth = () => {
    setCalendarDate(new Date());
  };

  if (isLoading) {
    return (
      <div className="bg-white rounded-lg border border-gray-200 p-10 text-center text-sm font-bold text-gray-500">
        Loading properties & units...
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5 animate-fade-in">
      {/* TOP BAR */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 border-b border-gray-300 pb-4">
        <div className="flex items-center gap-3">
          {selectedPropertyName && (
            <button
              type="button"
              onClick={() => {
                setSelectedPropertyName(null);
                setSelectedUnitFilter('ALL');
              }}
              className="px-3 py-1.5 text-xs font-bold bg-white hover:bg-gray-100 text-gray-800 border border-gray-300 rounded-lg shadow-2xs transition"
            >
              ← All Properties
            </button>
          )}
          <div>
            <span className="text-[11px] font-bold text-[#A9B1A6] uppercase tracking-wider">
              {selectedPropertyName ? 'Property Umbrella View' : 'Properties & Turnovers'}
            </span>
            <h1 className="text-2xl font-serif font-bold text-gray-900">
              {selectedPropertyName ? `🏨 ${selectedPropertyName}` : '🏨 Properties & Turnovers'}
            </h1>
          </div>
        </div>

        {/* PER-USER TOGGLES & LIST/MONTH SWITCHER */}
        <div className="flex flex-wrap items-center gap-2">
          {selectedPropertyName && (
            <div className="bg-gray-200 p-1 rounded-lg flex items-center gap-1 border border-gray-300">
              <button
                type="button"
                onClick={() => setViewMode('list')}
                className={`px-3 py-1 text-xs font-bold rounded transition ${
                  viewMode === 'list'
                    ? 'bg-white text-gray-900 shadow-sm'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                List
              </button>
              <button
                type="button"
                onClick={() => setViewMode('month')}
                className={`px-3 py-1 text-xs font-bold rounded transition ${
                  viewMode === 'month'
                    ? 'bg-white text-gray-900 shadow-sm'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                Month
              </button>
            </div>
          )}

          <label className="flex items-center gap-1.5 bg-white border border-gray-300 px-3 py-1.5 rounded-lg text-xs font-bold text-gray-700 cursor-pointer shadow-2xs">
            <input
              type="checkbox"
              checked={showCompleted}
              onChange={(e) => setShowCompleted(e.target.checked)}
              className="accent-[#5B7049] w-3.5 h-3.5"
            />
            <span>Show Completed</span>
          </label>

          <label
            className="flex items-center gap-1.5 bg-white border border-gray-300 px-3 py-1.5 rounded-lg text-xs font-bold text-gray-700 cursor-pointer shadow-2xs"
            title="Personal setting: hides property-tagged tasks from your standard List, Day, Week, and Month views"
          >
            <input
              type="checkbox"
              checked={Boolean(hidePropertyTasksOnBoard)}
              onChange={(e) => setHidePropertyTasksOnBoard(e.target.checked)}
              className="accent-teal-700 w-3.5 h-3.5"
            />
            <span>Hide property tasks on my main board</span>
          </label>
        </div>
      </div>

      {/* LEVEL 1: ALL PROPERTIES OVERVIEW */}
      {!selectedPropertyName && (
        <>
          {properties.length > 1 && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-gray-500">
                Properties:
              </span>
              {properties.map(prop => {
                const isHidden = hiddenProperties.includes(prop.name);
                return (
                  <button
                    key={prop.id}
                    type="button"
                    onClick={() => togglePropertyVisibility(prop.name)}
                    className={`px-3 py-1 rounded-full text-xs font-bold border transition ${
                      isHidden
                        ? 'bg-gray-100 text-gray-400 border-gray-200 line-through'
                        : 'bg-[#333333] text-white border-[#333333]'
                    }`}
                  >
                    {prop.name}
                  </button>
                );
              })}
              {hiddenProperties.length > 0 && (
                <button
                  type="button"
                  onClick={() => setHiddenProperties([])}
                  className="text-[11px] font-bold text-blue-700 hover:underline ml-1"
                >
                  Show All
                </button>
              )}
            </div>
          )}

          {visibleProperties.length === 0 ? (
            <div className="bg-white border border-dashed border-gray-300 rounded-lg p-8 text-center text-sm text-gray-500 font-bold">
              No properties visible. Clear filters or add properties in Settings.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {visibleProperties.map(prop => {
                const stats = getPropertyStats(prop.name);
                const unitsForProp = propertyUnits.filter(u => u.property_name === prop.name);
                return (
                  <div
                    key={prop.id}
                    onClick={() => {
                      setSelectedPropertyName(prop.name);
                      setSelectedUnitFilter('ALL');
                    }}
                    className="bg-white border border-gray-200 hover:border-[#5B7049] rounded-lg p-5 shadow-xs hover:shadow-md cursor-pointer transition flex flex-col gap-3"
                  >
                    <div className="flex justify-between items-start gap-2">
                      <div>
                        <h2 className="text-lg font-serif font-bold text-gray-900">{prop.name}</h2>
                        <span className="text-[11px] text-gray-500 font-semibold">
                          {unitsForProp.length} unit{unitsForProp.length === 1 ? '' : 's'}
                        </span>
                      </div>
                      <span className="text-xs font-bold bg-[#F4F3ED] border border-gray-300 text-gray-800 px-2.5 py-1 rounded-full">
                        {stats.total} task{stats.total === 1 ? '' : 's'}
                      </span>
                    </div>

                    <div className="flex flex-wrap gap-1.5 text-[10px] font-bold">
                      <span className="bg-teal-50 text-teal-900 border border-teal-200 px-2 py-0.5 rounded">
                        {prop.name}: {stats.wholePropCount}
                      </span>
                      <span className="bg-blue-50 text-blue-900 border border-blue-200 px-2 py-0.5 rounded">
                        Units: {stats.unitCount}
                      </span>
                      {stats.overdueCount > 0 && (
                        <span className="bg-red-100 text-red-800 border border-red-300 px-2 py-0.5 rounded animate-pulse">
                          {stats.overdueCount} Overdue
                        </span>
                      )}
                    </div>

                    <div className="text-[11px] font-bold text-[#5B7049] pt-2 border-t border-gray-100 mt-auto flex justify-between items-center">
                      <span>Open property tasks</span>
                      <span>→</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {/* LEVEL 2: INSIDE A SINGLE PROPERTY */}
      {selectedPropertyName && (
        <div className="flex flex-col gap-4">
          {/* Unit Filter Bar */}
          <div className="bg-white border border-gray-200 rounded-lg p-3 flex flex-wrap items-center gap-2 shadow-2xs">
            <span className="text-[11px] font-bold uppercase tracking-wider text-gray-500 mr-1">
              Filter:
            </span>

            <button
              type="button"
              onClick={() => setSelectedUnitFilter('ALL')}
              className={`px-3 py-1 rounded-full text-xs font-bold border transition ${
                selectedUnitFilter === 'ALL'
                  ? 'bg-[#333333] text-white border-[#333333]'
                  : 'bg-gray-50 text-gray-700 border-gray-300 hover:bg-gray-100'
              }`}
            >
              All ({propertyTasks.filter(t => t.propertyName === selectedPropertyName).length})
            </button>

            <button
              type="button"
              onClick={() => setSelectedUnitFilter('WHOLE')}
              className={`px-3 py-1 rounded-full text-xs font-bold border transition ${
                selectedUnitFilter === 'WHOLE'
                  ? 'bg-teal-700 text-white border-teal-700'
                  : 'bg-teal-50 text-teal-900 border-teal-200 hover:bg-teal-100'
              }`}
            >
              {selectedPropertyName} (
              {propertyTasks.filter(t => t.propertyName === selectedPropertyName && (!t.unitName || !String(t.unitName).trim())).length}
              )
            </button>

            {selectedPropUnits.map(unit => {
              const count = propertyTasks.filter(
                t => t.propertyName === selectedPropertyName && t.unitName === unit.unit_name
              ).length;
              const isSelected = selectedUnitFilter === unit.unit_name;
              return (
                <button
                  key={unit.id}
                  type="button"
                  onClick={() => setSelectedUnitFilter(unit.unit_name)}
                  className={`px-3 py-1 rounded-full text-xs font-bold border transition ${
                    isSelected
                      ? 'bg-[#5B7049] text-white border-[#5B7049]'
                      : 'bg-gray-50 text-gray-700 border-gray-300 hover:bg-gray-100'
                  }`}
                >
                  {unit.unit_name} ({count})
                </button>
              );
            })}
          </div>

          {/* LIST VIEW */}
          {viewMode === 'list' && (
            sortedDetailTasks.length === 0 ? (
              <div className="bg-white border border-dashed border-gray-300 rounded-lg p-8 text-center text-sm text-gray-500 font-bold">
                No {showCompleted ? '' : 'open '}tasks for{' '}
                {selectedUnitFilter === 'ALL'
                  ? selectedPropertyName
                  : selectedUnitFilter === 'WHOLE'
                  ? `${selectedPropertyName} (whole property)`
                  : selectedUnitFilter}
                .
              </div>
            ) : (
              <div className="flex flex-col gap-2.5">
                {sortedDetailTasks.map(task => {
                  const isCompleted = task.status === 'completed';
                  const isPast = isTaskPastDue(task);
                  const isPulsingNew = shouldPulseNewTask(task, currentUserName, userRole);
                  const displayDate = getDisplayDate(task);
                  const instanceDateStr = displayDate || formatDateKey(currentDate);
                  const locationTag = task.unitName && task.unitName.trim()
                    ? task.unitName
                    : selectedPropertyName;

                  return (
                    <div
                      key={task.id}
                      onClick={() => handleOpenModal(task, instanceDateStr)}
                      className={`bg-white p-3.5 rounded-lg border-l-4 shadow-2xs hover:shadow-md cursor-pointer transition flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 ${
                        isPulsingNew
                          ? 'animate-new-task-pulse ring-2 ring-emerald-500 bg-emerald-50/40 border-emerald-500'
                          : isPast
                          ? 'border-red-600 bg-red-50/40'
                          : isCompleted
                          ? 'border-gray-300 opacity-65'
                          : 'border-[#5B7049]'
                      }`}
                    >
                      <div className="flex items-start sm:items-center gap-3 min-w-0 w-full sm:w-2/3">
                        <span
                          className={`font-mono text-[11px] font-bold px-2 py-1 rounded shrink-0 border ${
                            isCompleted
                              ? 'bg-green-50 text-green-800 border-green-200'
                              : 'bg-gray-100 text-gray-700 border-gray-200'
                          }`}
                          title={isCompleted ? 'Date Completed' : 'Scheduled Date'}
                        >
                          {displayDate || 'Unscheduled'}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <h3 className={`font-bold text-sm truncate ${isCompleted ? 'line-through text-gray-500' : 'text-gray-900'}`}>
                              {task.title}
                            </h3>
                            <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-teal-100 text-teal-900 border border-teal-300">
                              {locationTag}
                            </span>
                            {task.company && (
                              <span className={`text-[9px] font-bold px-1.5 py-0.2 rounded border ${getCompanyBadgeStyle(task.company)}`}>
                                {task.company}
                              </span>
                            )}
                          </div>
                          {task.desc && (
                            <p className="text-xs text-gray-500 truncate mt-0.5">{task.desc}</p>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center justify-between sm:justify-end gap-3 w-full sm:w-auto shrink-0 pt-2 sm:pt-0 border-t sm:border-t-0 border-gray-100">
                        {isCompleted ? (
                          <span className="text-[10px] font-bold text-green-700 bg-green-100 px-2 py-0.5 rounded-full border border-green-300">
                            ✓ Completed
                          </span>
                        ) : (
                          renderPriorityPill(task, instanceDateStr)
                        )}

                        <div className="flex -space-x-1.5">
                          {(task.assignees || []).map((a, idx) => {
                            const m = getMemberConfig(a);
                            return (
                              <div
                                key={idx}
                                style={{ backgroundColor: m.color }}
                                title={m.name}
                                className="w-6 h-6 rounded-full border border-white text-white font-bold text-[10px] flex items-center justify-center shadow-2xs"
                              >
                                {m.initials}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          )}

          {/* MONTH VIEW */}
          {viewMode === 'month' && (
            <div className="flex flex-col gap-3">
              {/* Month Navigation Header */}
              <div className="flex items-center justify-between bg-white border border-gray-200 rounded-lg px-4 py-2.5 shadow-2xs">
                <div className="flex items-center gap-1 bg-gray-50 border border-gray-300 rounded-lg p-0.5">
                  <button
                    type="button"
                    onClick={handlePrevMonth}
                    className="px-2.5 py-1 text-sm font-bold text-gray-600 hover:bg-gray-200 rounded transition"
                  >
                    ‹
                  </button>
                  <button
                    type="button"
                    onClick={handleTodayMonth}
                    className="px-3 py-1 text-xs font-bold text-gray-700 hover:bg-gray-200 rounded transition border-x border-gray-200"
                  >
                    Today
                  </button>
                  <button
                    type="button"
                    onClick={handleNextMonth}
                    className="px-2.5 py-1 text-sm font-bold text-gray-600 hover:bg-gray-200 rounded transition"
                  >
                    ›
                  </button>
                </div>

                <h2 className="text-lg font-serif font-bold text-gray-900">
                  {calendarDate.toLocaleDateString('en-US', { month: 'long' })} {calendarDate.getFullYear()}
                </h2>

                <span className="text-[11px] font-bold text-gray-500 hidden sm:inline">
                  {filteredDetailTasks.length} task{filteredDetailTasks.length === 1 ? '' : 's'} matching filter
                </span>
              </div>

              {/* Calendar Grid */}
              <div className="flex flex-col border border-gray-300 rounded-lg overflow-hidden bg-white shadow-sm">
                <div className="grid grid-cols-7 bg-gray-100 border-b border-gray-300 text-center py-2 text-xs font-bold text-gray-600">
                  {daysOfWeek.map(d => <div key={d}>{d}</div>)}
                </div>

                <div className="grid grid-cols-7 divide-x divide-y divide-gray-200">
                  {Array.from({ length: 42 }).map((_, i) => {
                    const firstOfMonth = new Date(calendarDate.getFullYear(), calendarDate.getMonth(), 1);
                    const startDay = firstOfMonth.getDay();
                    const cellDate = new Date(calendarDate.getFullYear(), calendarDate.getMonth(), 1 - startDay + i);

                    const isCurrentMonthCell = cellDate.getMonth() === calendarDate.getMonth();
                    const dateStr = formatDateKey(cellDate);
                    const isTodayCell = dateStr === formatDateKey(new Date());

                    const dayTasks = filteredDetailTasks.filter(t => getDisplayDate(t) === dateStr);

                    return (
                      <div
                        key={i}
                        className={`p-1.5 min-h-[115px] flex flex-col transition ${
                          isCurrentMonthCell ? 'bg-white' : 'bg-gray-100/50 text-gray-400'
                        }`}
                      >
                        <span
                          className={`text-xs font-bold p-1 w-6 h-6 flex items-center justify-center ${
                            isTodayCell
                              ? 'bg-[#5B7049] text-white rounded-full'
                              : 'text-gray-500'
                          }`}
                        >
                          {cellDate.getDate()}
                        </span>

                        <div className="flex flex-col gap-1 mt-1 overflow-y-auto max-h-32">
                          {dayTasks.map(task => {
                            const member = getMemberConfig(task.assignees && task.assignees[0]);
                            const isCompleted = task.status === 'completed';
                            const isPast = !isCompleted && isTaskPastDue(task);
                            const isPulsingNew = !isCompleted && shouldPulseNewTask(task, currentUserName, userRole);
                            const locationTag = task.unitName && task.unitName.trim()
                              ? task.unitName
                              : selectedPropertyName;

                            if (isCompleted) {
                              return (
                                <div
                                  key={task.id}
                                  onClick={() => handleOpenModal(task, dateStr)}
                                  className={`bg-gray-200 text-gray-500 line-through text-[10px] font-semibold p-1.5 rounded cursor-pointer flex flex-col gap-0.5 hover:opacity-90 ${
                                    isCurrentMonthCell ? 'opacity-75' : 'opacity-35'
                                  }`}
                                >
                                  <span className="truncate">✓ {task.title}</span>
                                  <span className="text-[8px] font-bold px-1 py-0.2 rounded bg-white/80 text-gray-600 border border-gray-300 w-max leading-tight">
                                    {locationTag}
                                  </span>
                                </div>
                              );
                            }

                            return (
                              <div
                                key={task.id}
                                onClick={() => handleOpenModal(task, dateStr)}
                                style={{ backgroundColor: member.color }}
                                className={`text-white text-[10px] font-semibold p-1.5 rounded cursor-pointer hover:opacity-90 shadow-2xs flex flex-col gap-0.5 ${
                                  isPulsingNew
                                    ? 'animate-new-task-pulse ring-2 ring-emerald-400'
                                    : isPast
                                    ? 'ring-2 ring-red-500'
                                    : ''
                                } ${isCurrentMonthCell ? 'opacity-100' : 'opacity-45 grayscale'}`}
                              >
                                <div className="flex items-center justify-between gap-1">
                                  <span className="truncate font-bold leading-tight">{task.title}</span>
                                  {isPulsingNew && (
                                    <span className="text-[7px] bg-emerald-500 px-1 rounded font-bold shrink-0">NEW</span>
                                  )}
                                </div>
                                <span className="text-[8px] font-bold px-1 py-0.2 rounded bg-white/95 text-gray-800 border border-gray-300 w-max max-w-full truncate leading-tight">
                                  {locationTag}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}