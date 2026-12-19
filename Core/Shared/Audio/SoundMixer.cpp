#include "pch.h"
#include "Shared/Audio/SoundMixer.h"
#include "Shared/Emulator.h"
#include "Shared/RewindManager.h"
#include "Shared/Interfaces/IAudioProvider.h"

SoundMixer::SoundMixer(Emulator* emu)
{
	_emu = emu;
	_audioDevice = nullptr;
}

SoundMixer::~SoundMixer()
{
}

void SoundMixer::RegisterAudioDevice(IAudioDevice* audioDevice)
{
	_audioDevice = audioDevice;
}

void SoundMixer::RegisterAudioProvider(IAudioProvider* provider)
{
	_audioProviders.push_back(provider);
}

void SoundMixer::UnregisterAudioProvider(IAudioProvider* provider)
{
	vector<IAudioProvider*>& vec = _audioProviders;
	vec.erase(std::remove(vec.begin(), vec.end(), provider), vec.end());
}

AudioStatistics SoundMixer::GetStatistics()
{
	shared_ptr<IAudioDevice> soundManager = _emu->GetSoundManager();
	if(soundManager) {
		return soundManager->GetStatistics();
	} else {
		return {};
	}
}

void SoundMixer::StopAudio(bool clearBuffer)
{
	(void)clearBuffer;
}

void SoundMixer::PlayAudioBuffer(int16_t* samples, uint32_t sampleCount, uint32_t sourceRate)
{
	if(sampleCount == 0) {
		return;
	}

	_leftSample = samples[0];
	_rightSample = sampleCount > 1 ? samples[1] : samples[0];

	if(!_emu->IsRunAheadFrame()) {
		//Advance expansion-audio providers, then discard the mixed host buffer.
		for(IAudioProvider* provider : _audioProviders) {
			provider->MixAudio(samples, sampleCount, sourceRate);
		}

		RewindManager* rewindManager = _emu->GetRewindManager();
		if(rewindManager) {
			rewindManager->SendAudio(samples, sampleCount);
		}
	}
}

double SoundMixer::GetRateAdjustment()
{
	return 1.0;
}

void SoundMixer::GetLastSamples(int16_t& left, int16_t& right)
{
	left = _leftSample;
	right = _rightSample;
}
