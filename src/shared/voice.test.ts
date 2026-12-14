import { describe, expect, it } from 'vitest'
import { whisperDownload, whisperDtype, whisperFiles, whisperModel, whisperPrecision } from './voice'

describe('whisperModel', () => {
  it('uses the English-only model for English and the multilingual one otherwise', () => {
    expect(whisperModel('base', 'en')).toBe('onnx-community/whisper-base.en')
    expect(whisperModel('small', 'fr')).toBe('onnx-community/whisper-small')
  })
})

describe('whisperPrecision', () => {
  it('runs on the graphics chip when there is one, at fp16 where it can', () => {
    expect(whisperPrecision('webgpu-f16')).toBe('fp16+q4')
    expect(whisperPrecision('webgpu')).toBe('fp32+q4')
    expect(whisperPrecision('none')).toBe('q8')
  })

  it('names the dtypes and files each precision needs', () => {
    expect(whisperDtype('q8')).toBe('q8')
    expect(whisperDtype('fp16+q4')).toEqual({ encoder_model: 'fp16', decoder_model_merged: 'q4' })
    expect(whisperFiles('fp16+q4')).toEqual(['encoder_model_fp16.onnx', 'decoder_model_merged_q4.onnx'])
    expect(whisperFiles('q8')).toEqual(['encoder_model_quantized.onnx', 'decoder_model_merged_quantized.onnx'])
  })

  it('gives the download size for the size and precision', () => {
    expect(whisperDownload('base', 'fp16+q4')).toBe('about 170 MB')
    expect(whisperDownload('small', 'q8')).toBe('about 250 MB')
  })
})
