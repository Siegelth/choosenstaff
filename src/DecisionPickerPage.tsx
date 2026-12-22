import { useState } from 'react'
import type { FormEvent } from 'react'

type GeneratorMode = 'choice' | 'number'

export default function DecisionPickerPage() {
  const [mode, setMode] = useState<GeneratorMode>('choice')
  const [options, setOptions] = useState<string[]>([])
  const [newOptions, setNewOptions] = useState('')
  const [minimum, setMinimum] = useState('1')
  const [maximum, setMaximum] = useState('100')
  const [result, setResult] = useState('')

  const minValue = Number(minimum)
  const maxValue = Number(maximum)
  const numberRange = maxValue - minValue + 1
  const validNumberRange = minimum.trim() !== ''
    && maximum.trim() !== ''
    && Number.isSafeInteger(minValue)
    && Number.isSafeInteger(maxValue)
    && maxValue >= minValue
    && Number.isSafeInteger(numberRange)
    && numberRange > 0

  const addOptions = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const additions = [...new Set(newOptions.split(/\r?\n/).map((option) => option.trim()).filter(Boolean))]
      .filter((option) => !options.includes(option))
    if (!additions.length) return
    setOptions((current) => [...current, ...additions])
    setNewOptions('')
    setResult('')
  }

  const pickOption = () => {
    if (options.length < 2) return
    setResult(options[Math.floor(Math.random() * options.length)])
  }

  const generateNumber = () => {
    if (!validNumberRange) return
    setResult(String(minValue + Math.floor(Math.random() * numberRange)))
  }

  const changeMode = (nextMode: GeneratorMode) => {
    setMode(nextMode)
    setResult('')
  }

  return (
    <>
      <header className="page-heading">
        <div>
          <p className="eyebrow">QUICK DECISION · RANDOM GENERATOR</p>
          <h1>随机生成器</h1>
          <p className="page-description">添加任意候选项随机选择，或设定范围生成一个随机整数（含边界）。</p>
        </div>
      </header>

      <section className="panel decision-picker">
        <div className="decision-generator-tabs" role="group" aria-label="选择随机生成方式">
          <button
            aria-pressed={mode === 'choice'}
            className={`decision-mode-tab ${mode === 'choice' ? 'is-active' : ''}`}
            onClick={() => changeMode('choice')}
            type="button"
          >
            多选项抽取
          </button>
          <button
            aria-pressed={mode === 'number'}
            className={`decision-mode-tab ${mode === 'number' ? 'is-active' : ''}`}
            onClick={() => changeMode('number')}
            type="button"
          >
            随机数
          </button>
        </div>

        <div className={`decision-result ${result ? 'has-result' : ''}`} aria-live="polite">
          <span>{result ? '随机结果' : '等待生成'}</span>
          <strong>{result || (mode === 'choice' ? '添加候选项' : `${minimum || '…'} – ${maximum || '…'}`)}</strong>
        </div>

        {mode === 'choice' ? (
          <>
            <button
              className="button button-primary decision-pick-button"
              disabled={options.length < 2}
              onClick={pickOption}
              type="button"
            >
              ⚄ 随机抽取一项
            </button>
            <div className="decision-options">
              <div className="decision-options-heading">
                <div>
                  <p className="eyebrow">YOUR OPTIONS</p>
                  <h2>候选项 <span>{options.length}</span></h2>
                </div>
                <button
                  className="text-button"
                  disabled={!options.length}
                  onClick={() => {
                    setOptions([])
                    setResult('')
                  }}
                  type="button"
                >
                  清空
                </button>
              </div>
              <div className="decision-option-list">
                {options.map((option, index) => (
                  <span className="decision-option" key={`${option}-${index}`}>
                    {option}
                    <button
                      aria-label={`移除候选项：${option}`}
                      onClick={() => {
                        setOptions((current) => current.filter((_, optionIndex) => optionIndex !== index))
                        setResult('')
                      }}
                      type="button"
                    >
                      ×
                    </button>
                  </span>
                ))}
                {options.length < 2 && (
                  <p className="decision-empty">每行输入一个候选项，至少添加两项后即可抽取。</p>
                )}
              </div>
              <form className="decision-add-form" onSubmit={addOptions}>
                <label className="visually-hidden" htmlFor="decision-new-options">添加候选项，每行一项</label>
                <textarea
                  id="decision-new-options"
                  maxLength={2000}
                  onChange={(event) => setNewOptions(event.target.value)}
                  placeholder={'例如：\n选项一\n选项二'}
                  rows={3}
                  value={newOptions}
                />
                <button className="button button-outline" disabled={!newOptions.trim()} type="submit">添加候选项</button>
              </form>
            </div>
          </>
        ) : (
          <div className="decision-number-generator">
            <div className="decision-number-range">
              <label>
                最小值
                <input
                  onChange={(event) => {
                    setMinimum(event.target.value)
                    setResult('')
                  }}
                  step={1}
                  type="number"
                  value={minimum}
                />
              </label>
              <span aria-hidden="true">—</span>
              <label>
                最大值
                <input
                  onChange={(event) => {
                    setMaximum(event.target.value)
                    setResult('')
                  }}
                  step={1}
                  type="number"
                  value={maximum}
                />
              </label>
            </div>
            {!validNumberRange && (
              <p className="decision-range-error" role="alert">请输入有效整数范围，且最大值不能小于最小值。</p>
            )}
            <p></p>
            <button
              className="button button-primary decision-pick-button"
              disabled={!validNumberRange}
              onClick={generateNumber}
              type="button"
            >
              ⚄ 生成随机数
            </button>
          </div>
        )}
      </section>
    </>
  )
}
