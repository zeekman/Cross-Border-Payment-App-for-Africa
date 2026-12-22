import React from 'react';
import { CheckCircle } from 'lucide-react';
import { WIZARD_STEPS } from '../../utils/send/constants';

/** Progress indicator for the four-step send wizard. */
export default function StepIndicator({ step }) {
  return (
    <div className="flex items-center mb-6" aria-label="Progress" data-testid="send-progress" data-step={step}>
      {WIZARD_STEPS.map((label, i) => {
        const num = i + 1;
        return (
          <React.Fragment key={num}>
            <div className="flex flex-col items-center">
              <div
                data-testid={`send-step-indicator-${num}`}
                className={`w-8 h-8 rounded-full flex items-center justify-center text-sm font-bold shrink-0 ${
                  step > num
                    ? 'bg-primary-500 text-white'
                    : step === num
                    ? 'bg-primary-500 text-white ring-4 ring-primary-500/20'
                    : 'bg-gray-800 text-gray-500 border border-gray-700'
                }`}
                aria-current={step === num ? 'step' : undefined}
              >
                {step > num ? <CheckCircle size={16} /> : num}
              </div>
              <span
                className={`text-xs mt-1 hidden sm:block ${
                  step === num ? 'text-white' : 'text-gray-500'
                }`}
              >
                {label}
              </span>
            </div>
            {i < WIZARD_STEPS.length - 1 && (
              <div
                className={`flex-1 h-0.5 mx-1 mb-4 ${step > num ? 'bg-primary-500' : 'bg-gray-700'}`}
              />
            )}
          </React.Fragment>
        );
      })}
    </div>
  );
}
