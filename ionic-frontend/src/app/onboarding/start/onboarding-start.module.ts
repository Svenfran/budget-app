import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ReactiveFormsModule } from '@angular/forms';
import { IonicModule } from '@ionic/angular';
import { TranslateModule } from '@ngx-translate/core';
import { OnboardingStartPageRoutingModule } from './onboarding-start-routing.module';
import { OnboardingStartPage } from './onboarding-start.page';

@NgModule({
  imports: [
    CommonModule,
    ReactiveFormsModule,
    IonicModule,
    TranslateModule,
    OnboardingStartPageRoutingModule,
  ],
  declarations: [OnboardingStartPage]
})
export class OnboardingStartPageModule {}
